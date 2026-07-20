import { FormEvent, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api/client';
import { Payment, User } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { Button, Card, ErrorText, Input, Label, Usdc } from '../components/ui';

interface DeviceInfo {
  authSessionId: string;
  createdAt: string;
  expiresAt: string;
}

export function MePage() {
  const { user, setUser } = useAuth();
  const qc = useQueryClient();
  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [walletAddress, setWalletAddress] = useState(user?.walletAddress ?? '');
  const [slackChannelId, setSlackChannelId] = useState(user?.slackChannelId ?? '');
  const [meteringMode, setMeteringMode] = useState<'off' | 'basic' | 'deep'>(
    user?.meteringMode ?? 'off'
  );
  const [deepConsent, setDeepConsent] = useState(Boolean(user?.deepMeteringConsentAt));
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deviceCode, setDeviceCode] = useState<{ code: string; expiresInSeconds: number } | null>(
    null
  );
  const [justLinked, setJustLinked] = useState(false);

  const payments = useQuery({
    queryKey: ['payments'],
    queryFn: () => api<Payment[]>('/api/payments'),
  });

  const devices = useQuery({
    queryKey: ['devices'],
    queryFn: () => api<{ linked: boolean; devices: DeviceInfo[] }>('/api/me/devices'),
    enabled: user?.role === 'developer',
    // Poll often so a client-side Unlink clears the green badge within a few seconds.
    refetchInterval: deviceCode && !justLinked ? 2000 : 5000,
  });

  // While a code is on screen, poll until the client exchanges it.
  useEffect(() => {
    if (!deviceCode || justLinked) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const status = await api<{ used: boolean; expired: boolean }>(
          `/api/me/device-code/${deviceCode.code}/status`
        );
        if (cancelled) return;
        if (status.used) {
          setJustLinked(true);
          setDeviceCode(null);
          void qc.invalidateQueries({ queryKey: ['devices'] });
        } else if (status.expired) {
          setDeviceCode(null);
        }
      } catch {
        // ignore transient errors while polling
      }
    };
    const id = setInterval(tick, 2000);
    void tick();
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [deviceCode, justLinked, qc]);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const updated = await api<User>('/api/me', {
        method: 'PATCH',
        body: {
          displayName,
          walletAddress: walletAddress || undefined,
          slackChannelId: slackChannelId || undefined,
          ...(user?.role === 'developer'
            ? {
                meteringMode,
                ...(meteringMode === 'deep' ? { deepMeteringConsent: deepConsent } : {}),
              }
            : {}),
        },
      });
      setUser(updated);
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  }

  async function issueDeviceCode() {
    setError('');
    setJustLinked(false);
    try {
      const result = await api<{ code: string; expiresInSeconds: number }>('/api/me/device-code', {
        method: 'POST',
      });
      setDeviceCode(result);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not issue device code');
    }
  }

  async function unlinkAll() {
    setError('');
    try {
      await api('/api/me/devices', { method: 'DELETE' });
      setJustLinked(false);
      void qc.invalidateQueries({ queryKey: ['devices'] });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unlink failed');
    }
  }

  const linked = Boolean(devices.data?.linked);

  useEffect(() => {
    if (devices.data && !devices.data.linked) {
      setJustLinked(false);
    }
  }, [devices.data]);

  return (
    <div className="space-y-6 max-w-xl">
      <div>
        <h1 className="text-2xl font-bold">My Page</h1>
        <p className="text-subtle text-sm mt-1">
          {user?.email} · <span className="capitalize">{user?.role}</span>
        </p>
      </div>

      <Card>
        <form onSubmit={onSave} className="space-y-4">
          <div>
            <Label>Display name</Label>
            <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          </div>
          <div>
            <Label>
              {user?.role === 'employer' ? 'Solana funding wallet' : 'Solana payout wallet'}
            </Label>
            <Input
              value={walletAddress}
              onChange={(e) => setWalletAddress(e.target.value)}
              placeholder="Devnet public key"
            />
            <p className="text-xs text-muted mt-1">
              {user?.role === 'employer'
                ? 'You pay job escrow from this wallet (Solana Pay / Phantom).'
                : 'USDC payouts are sent to this address after verification.'}
            </p>
          </div>
          {user?.role === 'employer' && (
            <div>
              <Label>Slack channel ID (optional)</Label>
              <Input
                value={slackChannelId}
                onChange={(e) => setSlackChannelId(e.target.value)}
                placeholder="C0123456789"
              />
            </div>
          )}
          {user?.role === 'developer' && (
            <div className="space-y-2">
              <Label>AI metering mode</Label>
              <select
                className="w-full bg-surface2 border border-overlay/40 rounded-lg px-3 py-2 text-sm"
                value={meteringMode}
                onChange={(e) => setMeteringMode(e.target.value as 'off' | 'basic' | 'deep')}
              >
                <option value="off">Off — work budget only (no token metering)</option>
                <option value="basic">Basic — OpenAI-compatible proxy (no MITM)</option>
                <option value="deep">Deep — system proxy + local CA (Cursor etc.)</option>
              </select>
              <p className="text-xs text-muted">
                API keys never leave your IDE. Prompts (if metered) are E2EE and used only for AI
                verification, then deleted — employers never see them.
              </p>
              {meteringMode === 'deep' && (
                <label className="flex items-start gap-2 text-xs text-subtle">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={deepConsent}
                    onChange={(e) => setDeepConsent(e.target.checked)}
                  />
                  <span>
                    I consent to installing a local trust CA and system proxy while the bridge is
                    running. Settings are restored on Stop. Certificate-pinned apps may not be
                    metered.
                  </span>
                </label>
              )}
            </div>
          )}
          <ErrorText>{error}</ErrorText>
          {saved && <p className="text-green text-sm">Saved.</p>}
          <Button type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Save profile'}
          </Button>
        </form>
      </Card>

      {user?.role === 'developer' && (
        <Card className="space-y-3">
          <h2 className="font-semibold">Link local client</h2>

          {linked || justLinked ? (
            <div className="space-y-3">
              <div className="rounded-lg bg-green/15 border border-green/40 px-4 py-3">
                <p className="text-green font-semibold text-sm">Local client linked</p>
                <p className="text-subtle text-xs mt-1">
                  Device token is stored on this machine for ~90 days. Unlinking from the
                  desktop app also clears the server session (this badge updates within a few
                  seconds).
                </p>
                {devices.data?.devices[0] && (
                  <p className="text-muted text-xs mt-2">
                    Linked {new Date(devices.data.devices[0].createdAt).toLocaleString()} · expires{' '}
                    {new Date(devices.data.devices[0].expiresAt).toLocaleDateString()}
                  </p>
                )}
              </div>
              <div className="flex gap-2">
                <Button variant="ghost" onClick={issueDeviceCode}>
                  Link another device
                </Button>
                <Button variant="danger" onClick={unlinkAll}>
                  Unlink all
                </Button>
              </div>
            </div>
          ) : (
            <p className="text-sm text-subtle">
              Generate a 6-digit code and enter it in zk-devpay-client. The client exchanges it for
              a long-lived device token (password never leaves the browser).
            </p>
          )}

          {deviceCode && (
            <div className="bg-surface2 rounded-lg p-4 text-center space-y-2">
              <p className="text-xs text-subtle uppercase tracking-wide">Waiting for client…</p>
              <p className="text-3xl font-bold tracking-[0.3em] text-accent">{deviceCode.code}</p>
              <p className="text-xs text-muted">
                Expires in {Math.floor(deviceCode.expiresInSeconds / 60)} min · this page updates
                automatically when linked
              </p>
            </div>
          )}

          {!linked && !justLinked && !deviceCode && (
            <Button variant="ghost" onClick={issueDeviceCode}>
              Generate device code
            </Button>
          )}
        </Card>
      )}

      <Card className="space-y-3">
        <h2 className="font-semibold">Payment history</h2>
        {payments.isLoading && <p className="text-muted text-sm">Loading…</p>}
        {payments.data?.length === 0 && (
          <p className="text-subtle text-sm">No payments yet.</p>
        )}
        {payments.data?.map((p) => (
          <div
            key={p.paymentId}
            className="flex justify-between text-sm border-t border-overlay/30 pt-3 first:border-0 first:pt-0"
          >
            <div>
              <p className="capitalize">
                {p.type.replace('_', ' ')} · {p.status}
              </p>
              <p className="text-muted text-xs">{new Date(p.createdAt).toLocaleString()}</p>
            </div>
            <Usdc amount={p.amountUsdc} />
          </div>
        ))}
      </Card>
    </div>
  );
}
