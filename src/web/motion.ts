import { flushSync } from 'react-dom';
import { useEffect, useMemo, useRef, useState } from 'react';

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Tweens from the old value to the new one with an ease-out curve. */
export function useAnimatedNumber(value: number, ms = 500): number {
  const [shown, setShown] = useState(value);
  const current = useRef(value);
  useEffect(() => {
    const from = current.current;
    if (from === value || reducedMotion()) {
      current.current = value;
      setShown(value);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / ms);
      const v = from + (value - from) * (1 - Math.pow(1 - p, 3));
      current.current = v;
      setShown(v);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return shown;
}

/**
 * Returns the ids that appeared since the previous load, so new rows can
 * flash. Nothing is fresh on the first load or after scope changes.
 */
export function useFresh<K extends string | number>(ids: K[] | null, scope: unknown = null): Set<K> {
  const seen = useRef<{ scope: unknown; ids: Set<K> } | null>(null);
  const [fresh, setFresh] = useState<Set<K>>(() => new Set());
  const sig = ids ? ids.join(',') : null;
  useEffect(() => {
    if (!ids) return;
    const prev = seen.current;
    setFresh(prev && prev.scope === scope ? new Set(ids.filter((id) => !prev.ids.has(id))) : new Set());
    seen.current = { scope, ids: new Set(ids) };
  }, [sig, scope]);
  return fresh;
}

/** Client-side sort for a small table. Click the same column to flip it. */
export function useSort<T, K extends string>(rows: T[], get: Record<K, (row: T) => string | number>, initial: K | null = null) {
  const [key, setKey] = useState<K | null>(initial);
  const [dir, setDir] = useState<'asc' | 'desc'>('asc');
  const sorted = useMemo(() => {
    if (!key) return rows;
    const f = get[key];
    const out = [...rows].sort((a, b) => {
      const x = f(a);
      const y = f(b);
      return typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
    });
    return dir === 'asc' ? out : out.reverse();
  }, [rows, key, dir]);
  const sortBy = (k: K) => {
    if (k === key) setDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setKey(k);
      setDir('asc');
    }
  };
  return { sorted, key, dir, sortBy };
}

/** Runs a state change inside a view transition when the browser has them. */
export function withTransition(change: () => void) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  if (doc.startViewTransition && !reducedMotion()) doc.startViewTransition(() => flushSync(change));
  else change();
}
