import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, refreshSession, setAccessToken } from '../api/client';
import { User, UserRole } from '../api/types';

interface AuthState {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  signup: (input: {
    email: string;
    password: string;
    role: UserRole;
    displayName: string;
    walletAddress?: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
  setUser: (user: User) => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUserState] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  // Silent session restore from the refresh cookie on first load.
  useEffect(() => {
    refreshSession()
      .then((session) => {
        if (session) {
          setUserState(session.user);
        }
      })
      .finally(() => setLoading(false));
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const data = await api<{ accessToken: string; user: User }>('/api/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    setAccessToken(data.accessToken);
    setUserState(data.user);
  }, []);

  const signup = useCallback(
    async (input: {
      email: string;
      password: string;
      role: UserRole;
      displayName: string;
      walletAddress?: string;
    }) => {
      const data = await api<{ accessToken: string; user: User }>('/api/auth/signup', {
        method: 'POST',
        body: input,
      });
      setAccessToken(data.accessToken);
      setUserState(data.user);
    },
    []
  );

  const logout = useCallback(async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    setAccessToken(null);
    setUserState(null);
  }, []);

  const value = useMemo(
    () => ({ user, loading, login, signup, logout, setUser: setUserState }),
    [user, loading, login, signup, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
