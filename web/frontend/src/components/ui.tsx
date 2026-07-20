// Small shared UI primitives in the Catppuccin Mocha language.
import { JobStatus } from '../api/types';

export function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`bg-surface rounded-xl border border-overlay/40 p-5 ${className}`}>
      {children}
    </div>
  );
}

export function Button({
  children,
  variant = 'primary',
  className = '',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'danger' }) {
  const styles = {
    primary: 'bg-accent text-crust hover:opacity-90 disabled:bg-overlay disabled:text-muted',
    ghost: 'bg-surface2 text-text hover:bg-overlay disabled:text-muted',
    danger: 'bg-red text-crust hover:opacity-90 disabled:bg-overlay disabled:text-muted',
  }[variant];
  return (
    <button
      className={`px-4 py-2 rounded-lg font-semibold text-sm transition-colors disabled:cursor-not-allowed ${styles} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`w-full bg-surface2 text-text placeholder-muted rounded-lg px-3 py-2 text-sm border border-overlay/40 focus:border-accent focus:outline-none ${props.className ?? ''}`}
    />
  );
}

export function TextArea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      className={`w-full bg-surface2 text-text placeholder-muted rounded-lg px-3 py-2 text-sm border border-overlay/40 focus:border-accent focus:outline-none ${props.className ?? ''}`}
    />
  );
}

export function Label({ children }: { children: React.ReactNode }) {
  return <label className="block text-subtle text-xs font-semibold mb-1 uppercase tracking-wide">{children}</label>;
}

const STATUS_STYLES: Record<JobStatus, { label: string; cls: string }> = {
  draft: { label: 'Draft', cls: 'bg-overlay text-subtle' },
  open: { label: 'Open', cls: 'bg-blue/20 text-blue' },
  assigned: { label: 'Assigned', cls: 'bg-yellow/20 text-yellow' },
  working: { label: 'Working', cls: 'bg-yellow/20 text-yellow' },
  submitted: { label: 'Submitted', cls: 'bg-accent/20 text-accent' },
  verifying: { label: 'Verifying', cls: 'bg-accent/20 text-accent' },
  pending_review: { label: 'Pending review', cls: 'bg-red/20 text-red' },
  completed: { label: 'Completed', cls: 'bg-green/20 text-green' },
  rejected: { label: 'Rejected', cls: 'bg-red/20 text-red' },
  cancelled: { label: 'Cancelled', cls: 'bg-overlay text-muted' },
};

export function StatusBadge({ status }: { status: JobStatus }) {
  const s = STATUS_STYLES[status];
  return (
    <span className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-semibold ${s.cls}`}>
      {s.label}
    </span>
  );
}

export function Usdc({ amount }: { amount: number }) {
  return <span className="text-green font-semibold">{amount} USDC</span>;
}

export function ErrorText({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  return <p className="text-red text-sm mt-2">{children}</p>;
}
