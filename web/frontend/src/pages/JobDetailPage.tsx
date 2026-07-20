import { FormEvent, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import { api, ApiError } from '../api/client';
import { Job, Payment, Usage } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { Button, Card, ErrorText, Input, Label, StatusBadge, TextArea, Usdc } from '../components/ui';

interface EscrowPayment extends Payment {
  solanaPayUrl?: string;
}

export function JobDetailPage() {
  const { jobId = '' } = useParams();
  const { user } = useAuth();
  const qc = useQueryClient();
  const [error, setError] = useState('');
  const [deepLink, setDeepLink] = useState('');

  const jobQuery = useQuery({
    queryKey: ['job', jobId],
    queryFn: () => api<Job>(`/api/jobs/${jobId}`),
    refetchInterval: (q) => (q.state.data?.status === 'verifying' ? 3000 : false),
  });

  const job = jobQuery.data;
  const isEmployer = user?.userId === job?.employerId;
  const isAssignee = user?.userId === job?.assignedDeveloperId;
  const isWorking = job?.status === 'working' || job?.status === 'assigned';

  const usageQuery = useQuery({
    queryKey: ['usage', jobId],
    queryFn: () => api<Usage>(`/api/jobs/${jobId}/usage`),
    enabled: Boolean(job && (isEmployer || isAssignee) && isWorking),
    refetchInterval: 5000,
  });

  function invalidate() {
    void qc.invalidateQueries({ queryKey: ['job', jobId] });
    void qc.invalidateQueries({ queryKey: ['jobs'] });
  }

  const accept = useMutation({
    mutationFn: () => api<Job>(`/api/jobs/${jobId}/accept`, { method: 'POST' }),
    onSuccess: invalidate,
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Accept failed'),
  });

  const start = useMutation({
    mutationFn: () => api<Job & { deepLink: string }>(`/api/jobs/${jobId}/start`, { method: 'POST' }),
    onSuccess: (data) => {
      setDeepLink(data.deepLink);
      invalidate();
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Start failed'),
  });

  const cancel = useMutation({
    mutationFn: () => api<Job>(`/api/jobs/${jobId}/cancel`, { method: 'POST' }),
    onSuccess: invalidate,
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Cancel failed'),
  });

  const review = useMutation({
    mutationFn: (action: 'approve' | 'reject') =>
      api<Job>(`/api/jobs/${jobId}/review`, { method: 'POST', body: { action } }),
    onSuccess: invalidate,
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Review failed'),
  });

  const retryVerify = useMutation({
    mutationFn: () => api<Job>(`/api/jobs/${jobId}/verify`, { method: 'POST' }),
    onSuccess: invalidate,
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Verify failed'),
  });

  if (jobQuery.isLoading) {
    return <p className="text-muted">Loading…</p>;
  }
  if (!job) {
    return <p className="text-red">Job not found.</p>;
  }

  return (
    <div className="space-y-6">
      <div>
        <Link to="/jobs" className="text-sm text-subtle hover:text-accent">
          ← Jobs
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3 mt-2">
          <div>
            <h1 className="text-2xl font-bold">{job.title}</h1>
            {(job.techStack?.length ?? 0) > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-2">
                {job.techStack.map((t) => (
                  <span
                    key={t}
                    className="text-[11px] px-2 py-0.5 rounded-full bg-surface2 text-subtle border border-overlay/40"
                  >
                    {t}
                  </span>
                ))}
              </div>
            )}
          </div>
          <div className="text-right space-y-1">
            <StatusBadge status={job.status} />
            <div>
              <Usdc amount={job.budgetUsdc} />
              <p className="text-[11px] text-muted mt-0.5">
                work {job.workBudgetUsdc ?? job.budgetUsdc} USDC
                {(job.tokenBudgetUsdc ?? 0) > 0 &&
                  ` + tokens ≤ ${job.tokenBudgetUsdc} USDC` +
                    ((job.tokenRateUsdcPer1k ?? 0) > 0
                      ? ` @ ${job.tokenRateUsdcPer1k}/1k`
                      : '')}
              </p>
              {job.requireMetering && (
                <p className="text-[11px] text-accent mt-0.5">Metering required</p>
              )}
            </div>
          </div>
        </div>
      </div>

      <Card>
        <p className="text-sm whitespace-pre-wrap leading-relaxed">{job.description}</p>
        {(job.referenceLinks?.length ?? 0) > 0 && (
          <div className="mt-4 space-y-1">
            <p className="text-xs font-semibold uppercase tracking-wide text-subtle">References</p>
            {job.referenceLinks.map((url) => (
              <a
                key={url}
                href={url}
                target="_blank"
                rel="noreferrer"
                className="block text-sm text-accent hover:underline break-all"
              >
                {url}
              </a>
            ))}
          </div>
        )}
        {(job.employerAttachments?.length ?? 0) > 0 && (
          <p className="text-xs text-muted mt-3">
            Employer files: {job.employerAttachments.map((a) => a.fileName).join(', ')}
          </p>
        )}
      </Card>

      <ErrorText>{error}</ErrorText>

      {isEmployer && job.status === 'draft' && (
        <EscrowPanel jobId={job.jobId} onConfirmed={invalidate} />
      )}

      {user?.role === 'developer' && job.status === 'open' && (
        <Card className="flex items-center justify-between gap-3">
          <p className="text-sm text-subtle">
            Accept this job to start. AI metering is optional unless the employer requires it —
            you can submit deliverables without the local bridge (work budget only).
          </p>
          <Button onClick={() => accept.mutate()} disabled={accept.isPending}>
            Accept
          </Button>
        </Card>
      )}

      {isAssignee && job.status === 'assigned' && (
        <Card className="space-y-3">
          <p className="text-sm text-subtle">
            Registers an E2EE core session and opens the local zk-devpay-client deep link.
          </p>
          <Button onClick={() => start.mutate()} disabled={start.isPending}>
            {start.isPending ? 'Starting…' : 'Start work'}
          </Button>
          {deepLink && (
            <div className="bg-surface2 rounded-lg p-3 text-sm break-all">
              <p className="text-subtle text-xs mb-1">Deep link (open with the local client)</p>
              <a href={deepLink} className="text-accent hover:underline">
                {deepLink}
              </a>
              <p className="text-muted text-xs mt-2">
                Link the client first from My Page with a device code if you have not already.
              </p>
            </div>
          )}
        </Card>
      )}

      {(isEmployer || isAssignee) && isWorking && (
        <Card>
          <h2 className="font-semibold mb-2">Live token usage</h2>
          <p className="text-2xl font-bold text-accent">
            {(usageQuery.data?.totalTokens ?? job.lastUsageSync?.totalTokens ?? 0).toLocaleString()}
          </p>
          <p className="text-xs text-muted mt-1">
            {usageQuery.data?.syncLost
              ? 'Sync lost — no heartbeat in 10+ minutes'
              : usageQuery.data?.syncedAt
                ? `Last sync ${new Date(usageQuery.data.syncedAt).toLocaleTimeString()}`
                : 'Waiting for client heartbeat…'}
          </p>
          {job.workStartedAt && <WorkElapsed startedAt={job.workStartedAt} />}
        </Card>
      )}

      {isAssignee && (job.status === 'working' || job.status === 'assigned') && (
        <SubmitPanel jobId={job.jobId} onDone={invalidate} />
      )}

      {job.verifyError && (
        <Card className="space-y-3 border-red/40">
          <p className="text-sm text-red">{job.verifyError}</p>
          {(isAssignee || isEmployer) && (
            <Button onClick={() => retryVerify.mutate()} disabled={retryVerify.isPending}>
              Retry verification
            </Button>
          )}
        </Card>
      )}

      {job.status === 'verifying' && (
        <Card>
          <p className="text-sm text-subtle">Verification in progress (polling)…</p>
        </Card>
      )}

      {(job.verificationScore !== undefined || job.transactionHash) && (
        <Card className="space-y-2">
          <h2 className="font-semibold">Verification result</h2>
          {job.verificationScore !== undefined && (
            <p className="text-sm">
              Score: <span className="text-accent font-semibold">{job.verificationScore}</span>
              {job.auditResult && (
                <span className="text-muted"> · {job.auditResult}</span>
              )}
            </p>
          )}
          {job.reviewReason && <p className="text-sm text-subtle">{job.reviewReason}</p>}
          {job.transactionHash && (
            <p className="text-sm break-all">
              Payout tx:{' '}
              <span className="text-green font-mono text-xs">{job.transactionHash}</span>
            </p>
          )}
        </Card>
      )}

      {isEmployer && job.status === 'pending_review' && (
        <Card className="flex gap-3">
          <Button onClick={() => review.mutate('approve')} disabled={review.isPending}>
            Approve & pay
          </Button>
          <Button variant="danger" onClick={() => review.mutate('reject')} disabled={review.isPending}>
            Reject
          </Button>
        </Card>
      )}

      {isEmployer && (job.status === 'draft' || job.status === 'open') && (
        <Button variant="ghost" onClick={() => cancel.mutate()} disabled={cancel.isPending}>
          Cancel job
        </Button>
      )}

      {job.submissions && job.submissions.length > 0 && (
        <Card className="space-y-3">
          <h2 className="font-semibold">Submissions</h2>
          {job.submissions.map((s) => (
            <div key={s.submissionId} className="text-sm border-t border-overlay/30 pt-3 first:border-0 first:pt-0">
              {s.gitUrl && (
                <a href={s.gitUrl} className="text-accent hover:underline break-all" target="_blank" rel="noreferrer">
                  {s.gitUrl}
                </a>
              )}
              {s.note && <p className="text-subtle mt-1">{s.note}</p>}
              {s.attachments.length > 0 && (
                <p className="text-muted text-xs mt-1">
                  Attachments: {s.attachments.map((a) => a.fileName).join(', ')}
                </p>
              )}
              <p className="text-muted text-xs mt-1">{new Date(s.submittedAt).toLocaleString()}</p>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}

function WorkElapsed({ startedAt }: { startedAt: string }) {
  const [label, setLabel] = useState('00:00:00');
  useEffect(() => {
    const tick = () => {
      const seconds = Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000));
      const h = Math.floor(seconds / 3600);
      const m = Math.floor((seconds % 3600) / 60);
      const s = seconds % 60;
      setLabel(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [startedAt]);
  return (
    <p className="text-sm text-blue mt-3">
      Work time: <span className="font-semibold tabular-nums">{label}</span>
    </p>
  );
}

function EscrowPanel({ jobId, onConfirmed }: { jobId: string; onConfirmed: () => void }) {
  const [payment, setPayment] = useState<EscrowPayment | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function createEscrow() {
    setBusy(true);
    setError('');
    try {
      const p = await api<EscrowPayment>(`/api/jobs/${jobId}/escrow`, { method: 'POST' });
      setPayment(p);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Escrow failed');
    } finally {
      setBusy(false);
    }
  }

  async function checkEscrow() {
    setBusy(true);
    setError('');
    try {
      const res = await api<{ payment: EscrowPayment; jobStatus: string }>(
        `/api/jobs/${jobId}/escrow/check`,
        { method: 'POST' }
      );
      setPayment(res.payment);
      if (res.payment.status === 'confirmed') {
        onConfirmed();
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Check failed');
    } finally {
      setBusy(false);
    }
  }

  async function confirmMock() {
    setBusy(true);
    setError('');
    try {
      await api(`/api/jobs/${jobId}/escrow/confirm-mock`, { method: 'POST' });
      onConfirmed();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Mock confirm failed');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!payment || payment.status !== 'pending' || !payment.solanaPayUrl) {
      return;
    }
    const t = setInterval(() => {
      void checkEscrow();
    }, 4000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payment?.paymentId, payment?.status]);

  return (
    <Card className="space-y-4">
      <div>
        <h2 className="font-semibold">Fund escrow</h2>
        <p className="text-sm text-subtle mt-1">
          Pay the budget from <span className="text-text">your Solana wallet</span> (Phantom
          etc.) into the platform escrow via Solana Pay. After AI verification passes, escrow
          pays the developer. Set your funding wallet on My Page if you have not yet.
        </p>
      </div>
      {!payment && (
        <Button onClick={createEscrow} disabled={busy}>
          {busy ? 'Creating…' : 'Create Solana Pay request'}
        </Button>
      )}
      {payment?.solanaPayUrl && payment.status === 'pending' && (
        <div className="flex flex-col sm:flex-row gap-4 items-start">
          <div className="bg-white p-3 rounded-lg">
            <QRCodeSVG value={payment.solanaPayUrl} size={160} />
          </div>
          <div className="space-y-2 text-sm flex-1">
            <p className="text-subtle break-all">{payment.solanaPayUrl}</p>
            <Button variant="ghost" onClick={checkEscrow} disabled={busy}>
              Check on-chain
            </Button>
          </div>
        </div>
      )}
      <Button variant="ghost" onClick={confirmMock} disabled={busy}>
        Confirm without chain (demo / PAYMENTS_MOCK)
      </Button>
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}

function SubmitPanel({ jobId, onDone }: { jobId: string; onDone: () => void }) {
  const [gitUrl, setGitUrl] = useState('');
  const [githubRepo, setGithubRepo] = useState('');
  const [issueId, setIssueId] = useState('');
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<FileList | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const form = new FormData();
      if (gitUrl) form.append('gitUrl', gitUrl);
      if (githubRepo) form.append('githubRepo', githubRepo);
      if (issueId) form.append('issueId', issueId);
      if (note) form.append('note', note);
      if (files) {
        Array.from(files).forEach((f) => form.append('attachments', f));
      }
      await api(`/api/jobs/${jobId}/submit`, { method: 'POST', formData: form });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Submit failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2 className="font-semibold mb-3">Submit work</h2>
      <p className="text-sm text-subtle mb-4">
        Provide a git URL and/or GitHub repo (owner/repo), optional issue number for AI
        verification, and/or file attachments. At least one delivery artifact is required.
      </p>
      <form onSubmit={onSubmit} className="space-y-3">
        <div>
          <Label>Git URL</Label>
          <Input
            type="url"
            placeholder="https://github.com/…"
            value={gitUrl}
            onChange={(e) => setGitUrl(e.target.value)}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label>GitHub repo (owner/repo)</Label>
            <Input
              placeholder="acme/api"
              value={githubRepo}
              onChange={(e) => setGithubRepo(e.target.value)}
            />
          </div>
          <div>
            <Label>Issue ID (optional)</Label>
            <Input
              type="number"
              min={1}
              placeholder="104"
              value={issueId}
              onChange={(e) => setIssueId(e.target.value)}
            />
          </div>
        </div>
        <div>
          <Label>Note</Label>
          <TextArea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div>
          <Label>Attachments</Label>
          <Input type="file" multiple onChange={(e) => setFiles(e.target.files)} />
        </div>
        <ErrorText>{error}</ErrorText>
        <Button type="submit" disabled={busy}>
          {busy ? 'Submitting & verifying…' : 'Submit for verification'}
        </Button>
      </form>
    </Card>
  );
}
