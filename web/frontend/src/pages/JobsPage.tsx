import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { Job, TECH_SUGGESTIONS } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { Button, Card, Input, StatusBadge, Usdc } from '../components/ui';

export function JobsPage() {
  const { user } = useAuth();
  const [q, setQ] = useState('');
  const [techFilter, setTechFilter] = useState<string[]>([]);
  const [appliedQ, setAppliedQ] = useState('');
  const [appliedTech, setAppliedTech] = useState<string[]>([]);

  const queryString = useMemo(() => {
    const params = new URLSearchParams({ status: 'open' });
    if (appliedQ) params.set('q', appliedQ);
    if (appliedTech.length) params.set('tech', appliedTech.join(','));
    return params.toString();
  }, [appliedQ, appliedTech]);

  const board = useQuery({
    queryKey: ['jobs', 'board', queryString],
    queryFn: () => api<Job[]>(`/api/jobs?${queryString}`),
  });
  const mine = useQuery({
    queryKey: ['jobs', 'mine'],
    queryFn: () => api<Job[]>('/api/jobs?mine=true'),
  });

  function toggleTech(tag: string) {
    setTechFilter((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  }

  function applyFilters(e?: React.FormEvent) {
    e?.preventDefault();
    setAppliedQ(q.trim());
    setAppliedTech(techFilter);
  }

  function clearFilters() {
    setQ('');
    setTechFilter([]);
    setAppliedQ('');
    setAppliedTech([]);
  }

  return (
    <div className="space-y-8">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Jobs</h1>
          <p className="text-subtle text-sm mt-1">
            {user?.role === 'employer'
              ? 'Post work and fund escrow. Developers accept from the open board.'
              : 'Browse open jobs and accept work that fits your skills.'}
          </p>
        </div>
        {user?.role === 'employer' && (
          <Link to="/jobs/new">
            <Button>Post a job</Button>
          </Link>
        )}
      </div>

      <Card className="space-y-3">
        <form onSubmit={applyFilters} className="flex flex-col sm:flex-row gap-2">
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search title, description, tech…"
            className="flex-1"
          />
          <div className="flex gap-2">
            <Button type="submit">Search</Button>
            <Button type="button" variant="ghost" onClick={clearFilters}>
              Clear
            </Button>
          </div>
        </form>
        <div className="flex flex-wrap gap-2">
          {TECH_SUGGESTIONS.map((tag) => {
            const on = techFilter.includes(tag);
            return (
              <button
                key={tag}
                type="button"
                onClick={() => toggleTech(tag)}
                className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${
                  on
                    ? 'border-accent bg-accent/20 text-accent'
                    : 'border-overlay/50 text-subtle hover:text-text'
                }`}
              >
                {tag}
              </button>
            );
          })}
        </div>
        {(appliedQ || appliedTech.length > 0) && (
          <p className="text-xs text-muted">
            Filtering
            {appliedQ ? ` “${appliedQ}”` : ''}
            {appliedTech.length ? ` · ${appliedTech.join(', ')}` : ''}
          </p>
        )}
      </Card>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-subtle">Open board</h2>
        {board.isLoading && <p className="text-muted text-sm">Loading…</p>}
        {board.data?.length === 0 && (
          <Card>
            <p className="text-subtle text-sm">No open jobs match.</p>
          </Card>
        )}
        <div className="grid gap-3">
          {board.data?.map((job) => (
            <JobRow key={job.jobId} job={job} />
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-subtle">My jobs</h2>
        {mine.isLoading && <p className="text-muted text-sm">Loading…</p>}
        {mine.data?.length === 0 && (
          <Card>
            <p className="text-subtle text-sm">You have no jobs yet.</p>
          </Card>
        )}
        <div className="grid gap-3">
          {mine.data?.map((job) => (
            <JobRow key={job.jobId} job={job} />
          ))}
        </div>
      </section>
    </div>
  );
}

function JobRow({ job }: { job: Job }) {
  return (
    <Link to={`/jobs/${job.jobId}`}>
      <Card className="hover:border-accent/50 transition-colors">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-semibold">{job.title}</h3>
            <p className="text-subtle text-sm mt-1 line-clamp-2">{job.description}</p>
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
          <div className="text-right shrink-0 space-y-2">
            <StatusBadge status={job.status} />
            <div>
              <Usdc amount={job.budgetUsdc} />
            </div>
          </div>
        </div>
      </Card>
    </Link>
  );
}
