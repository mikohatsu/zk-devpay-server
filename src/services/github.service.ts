import { Octokit } from '@octokit/rest';
import { config } from '../config';

export interface GithubIssueContext {
  issueTitle: string;
  diffSnippet: string;
  commitCount: number;
}

function parseRepo(projectId: string): { owner: string; repo: string } {
  const fallback = config.githubRepo;
  const source = projectId.includes('/') ? projectId : fallback;
  const [owner, repo] = source.split('/');
  if (!owner || !repo) {
    throw new Error(`Invalid repository identifier: ${source}`);
  }
  return { owner, repo };
}

function truncateDiff(diff: string, maxChars = 8000): string {
  if (diff.length <= maxChars) {
    return diff;
  }
  return `${diff.slice(0, maxChars)}\n... [truncated]`;
}

export async function fetchIssueContext(
  projectId: string,
  issueId: number
): Promise<GithubIssueContext> {
  if (!config.githubToken) {
    throw new Error('GITHUB_TOKEN is not configured');
  }

  const octokit = new Octokit({ auth: config.githubToken });
  const { owner, repo } = parseRepo(projectId);

  const issueResponse = await octokit.issues.get({
    owner,
    repo,
    issue_number: issueId,
  });

  const issueTitle = issueResponse.data.title ?? `Issue #${issueId}`;

  const linkedPulls = await octokit.paginate(octokit.rest.issues.listEventsForTimeline, {
    owner,
    repo,
    issue_number: issueId,
    per_page: 100,
  });

  const pullNumbers = linkedPulls
    .filter((event) => event.event === 'cross-referenced' && 'source' in event)
    .map((event) => {
      const source = (event as { source?: { issue?: { pull_request?: unknown; number?: number } } })
        .source?.issue;
      if (source?.pull_request && source.number) {
        return source.number;
      }
      return null;
    })
    .filter((num): num is number => num !== null);

  let diffParts: string[] = [];
  let commitCount = 0;

  if (pullNumbers.length > 0) {
    for (const pullNumber of pullNumbers.slice(0, 3)) {
      const [pull, files] = await Promise.all([
        octokit.pulls.get({ owner, repo, pull_number: pullNumber }),
        octokit.pulls.listFiles({ owner, repo, pull_number: pullNumber, per_page: 100 }),
      ]);

      commitCount += pull.data.commits ?? 0;
      diffParts.push(
        files.data
          .map((file) => `File: ${file.filename}\n${file.patch ?? '[binary/no patch]'}`)
          .join('\n\n')
      );
    }
  } else {
    const search = await octokit.search.issuesAndPullRequests({
      q: `repo:${owner}/${repo} is:pr ${issueId} in:body`,
      per_page: 3,
    });

    for (const item of search.data.items) {
      if (!item.number) {
        continue;
      }
      const files = await octokit.pulls.listFiles({
        owner,
        repo,
        pull_number: item.number,
        per_page: 100,
      });
      commitCount += 1;
      diffParts.push(
        files.data
          .map((file) => `File: ${file.filename}\n${file.patch ?? '[binary/no patch]'}`)
          .join('\n\n')
      );
    }
  }

  if (diffParts.length === 0) {
    const commits = await octokit.issues.listComments({
      owner,
      repo,
      issue_number: issueId,
      per_page: 5,
    });
    commitCount = commits.data.length;
    diffParts = ['No linked pull request diff found for this issue.'];
  }

  return {
    issueTitle,
    diffSnippet: truncateDiff(diffParts.join('\n\n---\n\n')),
    commitCount,
  };
}
