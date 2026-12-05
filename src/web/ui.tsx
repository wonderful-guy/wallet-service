import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { useAnimatedNumber } from './motion';
import { formatMoney, type Currency } from './money';

const ICONS = {
  check: 'M3.5 8.5l3 3 6-7',
  alert: 'M8 5v3.5M8 11h.01M8 1.8l6.3 11.2H1.7z',
  x: 'M4 4l8 8M12 4l-8 8',
  chevronRight: 'M6 3.5 10.5 8 6 12.5',
  chevronDown: 'M3.5 6 8 10.5 12.5 6',
  arrowUp: 'M8 13V3M3.5 7.5 8 3l4.5 4.5',
  arrowDown: 'M8 3v10M3.5 8.5 8 13l4.5-4.5',
  lock: 'M4.5 7V5a3.5 3.5 0 0 1 7 0v2M3.5 7h9v6.5h-9z',
  bank: 'M2 6.5 8 2.5l6 4M3.5 7v5M6.5 7v5M9.5 7v5M12.5 7v5M2 13.5h12',
  signOut: 'M6.5 2.5h-4v11h4M10 5l3 3-3 3M13 8H6',
} as const;

export function Icon({ name, size = 16 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={ICONS[name]} />
    </svg>
  );
}

export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden>
      <rect x="2" y="6" width="24" height="17" rx="5" fill="#3b5bfd" />
      <path d="M2 12h24" stroke="#fff" strokeOpacity=".35" strokeWidth="1.5" />
      <rect x="16" y="14.5" width="10" height="5" rx="2.5" fill="#fff" />
      <circle cx="19" cy="17" r="1.2" fill="#3b5bfd" />
    </svg>
  );
}

export function Money({ amount, currency, signed }: { amount: number; currency: Currency; signed?: boolean }) {
  const text = formatMoney(Math.abs(amount), currency);
  const sign = signed ? (amount > 0 ? '+' : amount < 0 ? '−' : '') : amount < 0 ? '−' : '';
  return <span className={signed ? (amount > 0 ? 'pos' : amount < 0 ? 'neg' : '') : ''}>{sign + text}</span>;
}

/** Money that counts from the old value to the new one when it changes. */
export function AnimatedMoney({ amount, currency }: { amount: number; currency: Currency }) {
  const shown = Math.round(useAnimatedNumber(amount));
  return <Money amount={shown} currency={currency} />;
}

export function Card({ title, lead, children, actions, className }: { title: string; lead?: string; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <section className={className ? `card ${className}` : 'card'}>
      <div className="card-head">
        <h2>{title}</h2>
        {actions}
      </div>
      {lead && <p className="card-lead">{lead}</p>}
      {children}
    </section>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  block?: boolean;
  loading?: boolean;
};

/** A button that keeps its label and shows a spinner while loading. */
export function Button({ variant = 'secondary', size = 'md', block, loading, disabled, children, className, ...rest }: ButtonProps) {
  const cls = ['btn', variant, size === 'md' ? '' : size, block ? 'block' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <button {...rest} className={cls} disabled={disabled || loading} aria-busy={loading || undefined}>
      {loading && <span className="spinner" aria-hidden />}
      {children}
    </button>
  );
}

export function Field({ label, help, htmlFor, children }: { label: string; help?: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {help && <span className="help">{help}</span>}
    </div>
  );
}

/** Pill tabs with an indicator that slides to the active item. */
export function Pills<T extends string>({ items, value, onChange, label, mode, small }: { items: readonly T[]; value: T; onChange: (v: T) => void; label?: string; mode: 'nav' | 'toggle'; small?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [ind, setInd] = useState<{ left: number; width: number } | null>(null);
  const [ready, setReady] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const b = el.querySelector<HTMLElement>('[data-active="true"]');
      if (b) setInd({ left: b.offsetLeft, width: b.offsetWidth });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    void document.fonts?.ready.then(measure);
    return () => ro.disconnect();
  }, [value, items]);

  useEffect(() => {
    const id = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(id);
  }, []);

  return (
    <div ref={ref} className={`pills${small ? ' sm' : ''}${ready ? ' ready' : ''}`} role={mode === 'toggle' ? 'group' : undefined} aria-label={mode === 'toggle' ? label : undefined}>
      <span className="pills-ind" aria-hidden style={ind ? { transform: `translateX(${ind.left}px)`, width: ind.width } : { opacity: 0 }} />
      {items.map((item) => {
        const active = item === value;
        return (
          <button
            key={item}
            type="button"
            data-active={active}
            onClick={() => onChange(item)}
            {...(mode === 'nav' ? { 'aria-current': active ? ('page' as const) : undefined } : { 'aria-pressed': active })}
          >
            {item}
          </button>
        );
      })}
    </div>
  );
}

/** Inline message under a form. Success goes to a toast, so only errors show here. */
export function Notice({ message }: { message: { kind: 'ok' | 'error'; text: string } | null }) {
  if (!message || message.kind !== 'error') return null;
  return (
    <p className="notice error" role="alert">
      <Icon name="alert" />
      <span>{message.text}</span>
    </p>
  );
}

export function LoadError({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <p className="notice error" role="alert">
      <Icon name="alert" />
      <span>Could not load: {error}</span>
      <Button size="sm" onClick={onRetry}>Retry</Button>
    </p>
  );
}

export function Status({ value }: { value: string }) {
  return <span className={`status status-${value}`}>{value.replace(/_/g, ' ')}</span>;
}

export function When({ iso }: { iso: string }) {
  const d = new Date(iso);
  return <time dateTime={iso}>{d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>;
}

export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <svg width="56" height="44" viewBox="0 0 56 44" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <rect x="6" y="8" width="44" height="30" rx="6" />
        <path d="M6 17h44M14 28h10M14 23h18" />
        <circle cx="41" cy="27" r="3" />
      </svg>
      <p>{children}</p>
      {action}
    </div>
  );
}

export function Skeleton({ width = '100%', height = 14 }: { width?: number | string; height?: number }) {
  return <span className="skel" style={{ width, height }} aria-hidden />;
}

/** Placeholder shaped like a list of rows. */
export function SkeletonRows({ rows = 4, avatar = true }: { rows?: number; avatar?: boolean }) {
  return (
    <div className="skel-rows" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div className="skel-row" key={i}>
          {avatar && <span className="skel" style={{ width: 36, height: 36, borderRadius: '50%' }} aria-hidden />}
          <div className="skel-lines">
            <Skeleton width={`${55 - i * 6}%`} />
            <Skeleton width={`${35 - i * 3}%`} height={10} />
          </div>
          <Skeleton width={64} />
        </div>
      ))}
    </div>
  );
}

/** Column header that sorts its table. */
export function SortTh({ label, active, dir, onSort, num }: { label: string; active: boolean; dir: 'asc' | 'desc'; onSort: () => void; num?: boolean }) {
  return (
    <th className={num ? 'num' : undefined} aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="th-sort" onClick={onSort}>
        {label}
        <Icon name="chevronDown" size={12} />
      </button>
    </th>
  );
}

/* Toasts: a tiny store so any hook can raise one. */
interface ToastItem { id: number; kind: 'ok' | 'error'; text: string; leaving: boolean }
let toasts: ToastItem[] = [];
let nextToast = 1;
const listeners = new Set<() => void>();
const emit = (next: ToastItem[]) => {
  toasts = next;
  listeners.forEach((l) => l());
};

function dismissToast(id: number) {
  emit(toasts.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
  setTimeout(() => emit(toasts.filter((t) => t.id !== id)), 220);
}

export function toast(kind: 'ok' | 'error', text: string) {
  const id = nextToast++;
  emit([...toasts.slice(-3), { id, kind, text, leaving: false }]);
  setTimeout(() => dismissToast(id), 4200);
}

export function Toaster() {
  const items = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => toasts,
  );
  return (
    <div className="toasts" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.kind}${t.leaving ? ' leaving' : ''}`}>
          <span className="toast-icon"><Icon name={t.kind === 'ok' ? 'check' : 'alert'} size={14} /></span>
          <span>{t.text}</span>
          <button type="button" className="toast-close" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Modal confirm for actions that are hard to undo. */
export function ConfirmDialog({ open, title, children, confirmLabel, danger, onConfirm, onCancel }: { open: boolean; title: string; children?: ReactNode; confirmLabel: string; danger?: boolean; onConfirm: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="dialog"
      onClose={onCancel}
      onClick={(e) => {
        if (e.target === ref.current) onCancel();
      }}
    >
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          onConfirm();
        }}
      >
        <div className="dialog-body">
          <h2>{title}</h2>
          {children}
        </div>
        <div className="dialog-foot">
          <Button type="button" onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant={danger ? 'danger' : 'primary'}>{confirmLabel}</Button>
        </div>
      </form>
    </dialog>
  );
}
