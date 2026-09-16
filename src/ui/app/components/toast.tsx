import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

/**
 * Toasts are how every control reports back: "delay set", "store saved", or the
 * server's own error message when a write is refused.
 */

type Tone = 'ok' | 'error' | 'info';

interface Toast {
  id: number;
  message: string;
  tone: Tone;
}

interface ToastApi {
  push: (message: string, tone?: Tone) => void;
  /** Runs an API call, reporting failure as an error toast instead of throwing. */
  run: (action: () => Promise<unknown>, success?: string) => Promise<boolean>;
}

const ToastContext = createContext<ToastApi>({ push: () => {}, run: async () => false });

export function useToast(): ToastApi {
  return useContext(ToastContext);
}

let nextId = 1;

export function ToastHost({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const push = useCallback((message: string, tone: Tone = 'info') => {
    const id = nextId++;
    setToasts((current) => [...current, { id, message, tone }]);
    setTimeout(() => setToasts((current) => current.filter((toast) => toast.id !== id)), 3200);
  }, []);

  const run = useCallback(
    async (action: () => Promise<unknown>, success?: string) => {
      try {
        await action();
        if (success) push(success, 'ok');
        return true;
      } catch (error) {
        push(error instanceof Error ? error.message : String(error), 'error');
        return false;
      }
    },
    [push],
  );

  const api = useMemo(() => ({ push, run }), [push, run]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex flex-col gap-2">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            role="status"
            className={`rounded-lg border border-line border-l-[3px] bg-panel px-3 py-1.5 text-[13px] shadow-lg ${
              toast.tone === 'error' ? 'border-l-danger' : toast.tone === 'ok' ? 'border-l-ok' : 'border-l-accent'
            }`}
          >
            {toast.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
