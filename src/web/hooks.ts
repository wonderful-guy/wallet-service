import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiFailure, newKey } from './api';
import { toast } from './ui';

/** Loads data and reloads when deps change or reload() is called. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    load()
      .then((d) => live && (setData(d), setError(null)))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [...deps, tick]);
  const reload = useCallback(() => {
    setError(null);
    setTick((t) => t + 1);
  }, []);
  return { data, error, loading: data === null && error === null, reload };
}

/**
 * Submits a POST with an Idempotency-Key. The key stays the same while the
 * request has no answer (so a retry after a network error is safe) and is
 * replaced once the server answers, success or not.
 */
export function useSubmit() {
  const key = useRef(newKey());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const submit = useCallback(async (run: (key: string) => Promise<string>) => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await run(key.current);
      key.current = newKey();
      setMessage({ kind: 'ok', text });
      toast('ok', text);
      return true;
    } catch (err) {
      if (err instanceof ApiFailure) key.current = newKey();
      // fetch rejects with a TypeError when the request never got an answer.
      const text =
        err instanceof TypeError
          ? `Network error. Press again to retry, it is safe (${err.message})`
          : (err as Error).message;
      setMessage({ kind: 'error', text });
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  return { submit, busy, message };
}
