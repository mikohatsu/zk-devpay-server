import { FormEvent, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import { Job, TECH_SUGGESTIONS } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { Button, Card, ErrorText, Input, Label, TextArea } from '../components/ui';

export function JobNewPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [workBudgetUsdc, setWorkBudgetUsdc] = useState('0.01');
  const [tokenRateUsdcPer1k, setTokenRateUsdcPer1k] = useState('0');
  const [tokenBudgetUsdc, setTokenBudgetUsdc] = useState('0');
  const [requireMetering, setRequireMetering] = useState(false);
  const [techStack, setTechStack] = useState<string[]>([]);
  const [customTech, setCustomTech] = useState('');
  const [referenceLinks, setReferenceLinks] = useState('');
  const [files, setFiles] = useState<FileList | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (user?.role !== 'employer') {
    return <p className="text-subtle">Only employers can post jobs.</p>;
  }

  function toggleTech(tag: string) {
    setTechStack((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag].slice(0, 12)
    );
  }

  function addCustomTech() {
    const t = customTech.trim();
    if (!t) return;
    setTechStack((prev) => (prev.includes(t) ? prev : [...prev, t].slice(0, 12)));
    setCustomTech('');
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const form = new FormData();
      form.append('title', title);
      form.append('description', description);
      form.append('workBudgetUsdc', workBudgetUsdc);
      form.append('tokenRateUsdcPer1k', tokenRateUsdcPer1k || '0');
      form.append('tokenBudgetUsdc', tokenBudgetUsdc || '0');
      form.append('requireMetering', requireMetering ? 'true' : 'false');
      form.append('techStack', JSON.stringify(techStack));
      const links = referenceLinks
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      form.append('referenceLinks', JSON.stringify(links));
      if (files) {
        Array.from(files).forEach((f) => form.append('attachments', f));
      }
      const job = await api<Job>('/api/jobs', { method: 'POST', formData: form });
      navigate(`/jobs/${job.jobId}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create job');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Post a job</h1>
        <p className="text-subtle text-sm mt-1">
          Describe the work in the description. Reference links and files are optional. Developers
          attach the GitHub repo / issue when they submit.
        </p>
      </div>
      <Card>
        <form onSubmit={onSubmit} className="space-y-4">
          <div>
            <Label>Title</Label>
            <Input required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div>
            <Label>Description</Label>
            <TextArea
              required
              rows={6}
              maxLength={5000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What to build, acceptance criteria, issue context…"
            />
          </div>
          <div>
            <Label>Tech stack</Label>
            <div className="flex flex-wrap gap-2 mb-2">
              {TECH_SUGGESTIONS.map((tag) => {
                const on = techStack.includes(tag);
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
            <div className="flex gap-2">
              <Input
                value={customTech}
                onChange={(e) => setCustomTech(e.target.value)}
                placeholder="Custom label"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addCustomTech();
                  }
                }}
              />
              <Button type="button" variant="ghost" onClick={addCustomTech}>
                Add
              </Button>
            </div>
            {techStack.length > 0 && (
              <p className="text-xs text-muted mt-2">Selected: {techStack.join(', ')}</p>
            )}
          </div>
          <div>
            <Label>Reference links (optional, one per line)</Label>
            <TextArea
              rows={3}
              value={referenceLinks}
              onChange={(e) => setReferenceLinks(e.target.value)}
              placeholder="https://figma.com/…&#10;https://docs.example.com/…"
            />
          </div>
          <div>
            <Label>Attachments (optional)</Label>
            <Input type="file" multiple onChange={(e) => setFiles(e.target.files)} />
          </div>
          <div>
            <Label>Work budget (USDC)</Label>
            <Input
              required
              type="number"
              step="0.01"
              min="0.01"
              value={workBudgetUsdc}
              onChange={(e) => setWorkBudgetUsdc(e.target.value)}
            />
            <p className="text-xs text-muted mt-1">
              Paid for the deliverable even if the developer never meters AI tokens.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Token rate (USDC / 1k)</Label>
              <Input
                type="number"
                step="0.001"
                min="0"
                value={tokenRateUsdcPer1k}
                onChange={(e) => setTokenRateUsdcPer1k(e.target.value)}
              />
            </div>
            <div>
              <Label>Token budget cap (USDC)</Label>
              <Input
                type="number"
                step="0.01"
                min="0"
                value={tokenBudgetUsdc}
                onChange={(e) => setTokenBudgetUsdc(e.target.value)}
              />
            </div>
          </div>
          <p className="text-xs text-muted -mt-2">
            Escrow locks work + token budgets. Token charges apply only when the developer opts into
            metering. Employers never see prompts (AI verification only, then deleted).
          </p>
          <label className="flex items-center gap-2 text-sm text-subtle">
            <input
              type="checkbox"
              checked={requireMetering}
              onChange={(e) => setRequireMetering(e.target.checked)}
            />
            Require AI metering (basic/deep) for this job
          </label>
          <ErrorText>{error}</ErrorText>
          <Button type="submit" disabled={busy}>
            {busy ? 'Creating…' : 'Create draft'}
          </Button>
        </form>
      </Card>
    </div>
  );
}
