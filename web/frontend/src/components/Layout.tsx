import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Button } from './ui';

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `text-sm font-medium transition-colors ${isActive ? 'text-accent' : 'text-subtle hover:text-text'}`;

export function Layout() {
  const { user, logout } = useAuth();

  return (
    <div className="min-h-screen bg-base">
      <header className="border-b border-overlay/40 bg-surface/80 backdrop-blur sticky top-0 z-10">
        <div className="max-w-5xl mx-auto px-4 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-6">
            <NavLink to="/jobs" className="font-bold text-accent text-lg tracking-tight">
              zk-DevPay
            </NavLink>
            <nav className="flex items-center gap-4">
              <NavLink to="/jobs" className={linkClass}>
                Jobs
              </NavLink>
              {user?.role === 'employer' && (
                <>
                  <NavLink to="/jobs/new" className={linkClass}>
                    Post
                  </NavLink>
                  <NavLink to="/review" className={linkClass}>
                    Review
                  </NavLink>
                </>
              )}
              <NavLink to="/me" className={linkClass}>
                My Page
              </NavLink>
            </nav>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted hidden sm:inline">
              {user?.displayName} · {user?.role}
            </span>
            <Button variant="ghost" onClick={() => logout()}>
              Log out
            </Button>
          </div>
        </div>
      </header>
      <main className="max-w-5xl mx-auto px-4 py-8">
        <Outlet />
      </main>
    </div>
  );
}
