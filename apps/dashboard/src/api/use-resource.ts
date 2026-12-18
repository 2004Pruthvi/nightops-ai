import { useEffect, useState } from 'react';

export function useResource<T>(load: (signal: AbortSignal) => Promise<T>, revision: number, enabled = true, key = '') {
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void load(controller.signal).then((data) => {
      if (!controller.signal.aborted) setState({ key, data });
    }, (reason: unknown) => {
      if (!controller.signal.aborted) {
        const error = reason instanceof Error ? reason.message : 'Unexpected NightOps error.';
        setState((previous) => ({ ...(previous?.key === key ? previous : {}), key, error }));
      }
    });
    return () => { controller.abort(); };
  }, [load, revision, enabled, key]);
  const visible = enabled && state?.key === key ? state : undefined;
  return { data: visible?.data, error: visible?.error, replace: (data: T) => { setState({ key, data }); } };
}
