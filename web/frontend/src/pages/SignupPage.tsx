import { FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../api/client';
import { UserRole } from '../api/types';
import { Button, Card, ErrorText, Input, Label } from '../components/ui';

export function SignupPage() {
  const { signup } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<UserRole>('developer');
  const [walletAddress, setWalletAddress] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await signup({
        email,
        password,
        role,
        displayName,
        walletAddress: walletAddress || undefined,
      });
      navigate('/jobs');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Signup failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col items-center justify-center px-4 bg-base">
      <div className="mb-8 text-center">
        <h1 className="text-4xl font-bold text-accent tracking-tight">zk-DevPay</h1>
        <p className="text-subtle mt-2 text-sm">Join as a developer or employer</p>
      </div>
      <Card className="w-full max-w-md">
        <h2 className="text-xl font-semibold mb-4">Create account</h2>
        <form onSubmit={onSubmit} className="space-y-4">
          <div>
            <Label>Display name</Label>
            <Input required value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          </div>
          <div>
            <Label>Email</Label>
            <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div>
            <Label>Password (min 8)</Label>
            <Input
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <div>
            <Label>Role</Label>
            <div className="flex gap-2">
              {(['developer', 'employer'] as UserRole[]).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRole(r)}
                  className={`flex-1 py-2 rounded-lg text-sm font-semibold capitalize border transition-colors ${
                    role === r
                      ? 'border-accent bg-accent/15 text-accent'
                      : 'border-overlay/40 text-subtle hover:text-text'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>
          <div>
            <Label>
              {role === 'employer'
                ? 'Solana wallet (pays escrow — optional now, can set later)'
                : 'Solana payout wallet (optional, can set later)'}
            </Label>
            <Input
              value={walletAddress}
              onChange={(e) => setWalletAddress(e.target.value)}
              placeholder="Devnet public key"
            />
            {role === 'employer' && (
              <p className="text-xs text-muted mt-1">
                Escrow deposits come from this wallet via Solana Pay (Phantom etc.).
              </p>
            )}
          </div>
          <ErrorText>{error}</ErrorText>
          <Button type="submit" disabled={busy} className="w-full">
            {busy ? 'Creating…' : 'Create account'}
          </Button>
        </form>
        <p className="text-sm text-subtle mt-4">
          Already have an account?{' '}
          <Link to="/login" className="text-accent hover:underline">
            Sign in
          </Link>
        </p>
      </Card>
    </div>
  );
}
