import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import { Job } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { Button, Card, StatusBadge, Usdc } from '../components/ui';
import { useState } from 'react';

export function ReviewPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [error, setError] = useState('');

  const pending = useQuery({
    queryKey: ['jobs', 'pending_review'],
    queryFn: () => api<Job[]>('/api/jobs?mine=true&status=pending_review'),
    enabled: user?.role === 'employer',
  });

  const review = useMutation({
    mutationFn: ({ jobId, action }: { jobId: string; action: 'approve' | 'reject' }) =>
      api<Job>(`/api/jobs/${jobId}/review`, { method: 'POST', body: { action } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Review failed'),
  });

  if (user?.role !== 'employer') {
    return <p className="text-subtle">Employer only.</p>;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Manual review</h1>
        <p className="text-subtle text-sm mt-1">
          Jobs that failed AI verification. Approve to pay, or reject.
        </p>
      </div>
      {error && <p className="text-red text-sm">{error}</p>}
      {pending.isLoading && <p className="text-muted text-sm">Loading…</p>}
      {pending.data?.length === 0 && (
        <Card>
          <p className="text-subtle text-sm">No jobs awaiting review.</p>
        </Card>
      )}
      <div className="grid gap-3">
        {pending.data?.map((job) => (
          <Card key={job.jobId} className="space-y-3">
            <div className="flex justify-between gap-3">
              <div>
                <Link to={`/jobs/${job.jobId}`} className="font-semibold hover:text-accent">
                  {job.title}
                </Link>
                <p className="text-sm text-subtle mt-1">
                  Score {job.verificationScore ?? '—'}
                  {job.auditResult ? ` · ${job.auditResult}` : ''}
                </p>
                {job.reviewReason && (
                  <p className="text-sm text-muted mt-1">{job.reviewReason}</p>
                )}
              </div>
              <div className="text-right space-y-1">
                <StatusBadge status={job.status} />
                <div>
                  <Usdc amount={job.budgetUsdc} />
                </div>
              </div>
            </div>
            <div className="flex gap-2">
              <Button
                onClick={() => review.mutate({ jobId: job.jobId, action: 'approve' })}
                disabled={review.isPending}
              >
                Approve & pay
              </Button>
              <Button
                variant="danger"
                onClick={() => review.mutate({ jobId: job.jobId, action: 'reject' })}
                disabled={review.isPending}
              >
                Reject
              </Button>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
