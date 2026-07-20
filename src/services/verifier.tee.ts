// V2 verifier backend: per-request one-shot Confidential Space VM.
//
// Lifecycle:
//   1. settle -> createVerificationJob() -> launchTeeVerifierVm()
//   2. The Confidential Space launcher boots the hardened COS image, pulls
//      TEE_WORKLOAD_IMAGE (zk-devpay-verifier with RUN_MODE=job), and injects
//      the tee-env-* metadata below as container env vars.
//   3. The workload pulls the job from /api/internal/jobs/:jobId, decrypts
//      the prompts INSIDE the TEE, scores with Gemini, and posts the result
//      to /api/internal/jobs/:jobId/result.
//   4. The result callback handler calls deleteTeeVerifierVm() to tear the
//      VM down. Nothing stateful survives between requests.
//
// Security note: in production, bind the session private key secret to a
// Workload Identity Pool with a Confidential Space attestation policy
// (image digest + non-debug + SEV) so the key is only released to a genuine
// TEE running the exact verifier image. See docs/DEPLOYMENT.md.
import { InstancesClient } from '@google-cloud/compute';
import { config } from '../config';
import { errorFields, logger } from '../utils/logger';

const instancesClient = new InstancesClient();

export function teeVmName(jobId: string): string {
  // job_abc123 -> zk-verifier-abc123 (VM names must match [a-z][-a-z0-9]*)
  return `zk-verifier-${jobId.replace(/^job_/, '').toLowerCase()}`;
}

export async function launchTeeVerifierVm(input: {
  jobId: string;
  jobToken: string;
}): Promise<string> {
  const vmName = teeVmName(input.jobId);
  const { zone, machineType, workloadImage, vmServiceAccount, confidentialSpaceImage, network } =
    config.tee;

  // tee-env-* metadata keys become env vars inside the workload container —
  // this is the official Confidential Space mechanism for parameter passing.
  const metadataItems = [
    { key: 'tee-image-reference', value: workloadImage },
    // One-shot semantics: never restart the workload container.
    { key: 'tee-restart-policy', value: 'Never' },
    // MONITORING: the production Confidential Space image does NOT export
    // container stdout/stderr by default (data-exfiltration guard). This
    // opt-in redirects workload logs to Cloud Logging so each TEE stage
    // (job pull / decrypt / verify / callback) is observable. The workload
    // logger only emits counts/scores — never prompt plaintext (see
    // zk-devpay-verifier/src/utils/logger.ts rules).
    { key: 'tee-container-log-redirect', value: 'true' },
    { key: 'tee-env-RUN_MODE', value: 'job' },
    { key: 'tee-env-JOB_ID', value: input.jobId },
    { key: 'tee-env-JOB_TOKEN', value: input.jobToken },
    { key: 'tee-env-SERVER_URL', value: config.serverPublicUrl },
    { key: 'tee-env-GCP_PROJECT_ID', value: config.gcpProjectId },
    // Gemini key is fetched from Secret Manager inside the TEE; only the
    // secret ID travels through metadata.
    { key: 'tee-env-GEMINI_SECRET_ID', value: 'gemini-api-key' },
  ];

  const [operation] = await instancesClient.insert({
    project: config.gcpProjectId,
    zone,
    instanceResource: {
      name: vmName,
      machineType: `zones/${zone}/machineTypes/${machineType}`,
      // AMD SEV memory encryption — the core of Confidential VM.
      confidentialInstanceConfig: { enableConfidentialCompute: true },
      // Confidential VMs cannot live-migrate on all families; terminate on maintenance.
      scheduling: { onHostMaintenance: 'TERMINATE' },
      shieldedInstanceConfig: { enableSecureBoot: true },
      disks: [
        {
          boot: true,
          autoDelete: true,
          initializeParams: { sourceImage: confidentialSpaceImage },
        },
      ],
      networkInterfaces: [
        {
          network,
          // External NAT so the workload can reach the server callback URL and
          // Gemini API. Replace with Cloud NAT + no external IP in production.
          accessConfigs: [{ name: 'External NAT', type: 'ONE_TO_ONE_NAT' }],
        },
      ],
      serviceAccounts: [
        {
          email: vmServiceAccount,
          scopes: ['https://www.googleapis.com/auth/cloud-platform'],
        },
      ],
      metadata: { items: metadataItems },
    },
  });

  // Do not wait for the operation: VM boot takes 1-2 minutes and settle
  // already returned 202. Insert errors surface via the operation object;
  // boot-time failures (quota, image pull) are caught by the job sweeper
  // (jobSweeper.ts) which reverts stuck sessions after a timeout.
  if (operation.error) {
    logger.error('tee.vm_launch_failed', {
      jobId: input.jobId,
      vmName,
      zone,
      errorMessage: JSON.stringify(operation.error),
    });
    throw new Error(`Failed to create TEE VM: ${JSON.stringify(operation.error)}`);
  }

  logger.info('tee.vm_launch_requested', {
    jobId: input.jobId,
    vmName,
    zone,
    machineType,
  });

  return vmName;
}

export interface TeeVmContext {
  jobId?: string;
  sessionId?: string;
}

export async function deleteTeeVerifierVm(
  vmName: string,
  context: TeeVmContext = {}
): Promise<void> {
  try {
    await instancesClient.delete({
      project: config.gcpProjectId,
      zone: config.tee.zone,
      instance: vmName,
    });
    logger.info('tee.vm_deleted', { vmName, ...context });
  } catch (error) {
    // Best effort: an orphaned VM self-terminates its workload (restart
    // policy Never) and is swept by the job sweeper. Do not fail the
    // settlement pipeline over VM deletion.
    logger.error('tee.vm_delete_failed', { vmName, ...context, ...errorFields(error) });
  }
}
