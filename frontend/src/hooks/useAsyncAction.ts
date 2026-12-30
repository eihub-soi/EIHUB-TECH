import { useCallback, useEffect, useRef, useState } from "react";

export type AsyncActionPhase = "idle" | "loading" | "success" | "error";

export interface AsyncActionState<TArgs extends unknown[], TResult> {
  phase: AsyncActionPhase;
  isLoading: boolean;
  error: string | null;
  run: (...args: TArgs) => Promise<TResult | undefined>;
  resetError: () => void;
}

/**
 * Shared button/action lifecycle hook:
 * IDLE -> LOADING -> SUCCESS / ERROR -> IDLE
 * Prevents duplicate concurrent submissions via a synchronous ref guard,
 * clears loading state in finally, and avoids state updates after unmount.
 */
export function useAsyncAction<TArgs extends unknown[], TResult = void>(
  action: (...args: TArgs) => Promise<TResult>,
): AsyncActionState<TArgs, TResult> {
  const [phase, setPhase] = useState<AsyncActionPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const actionRef = useRef(action);
  actionRef.current = action;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const resetError = useCallback(() => {
    if (mountedRef.current) {
      setError(null);
      setPhase((prev) => (prev === "error" ? "idle" : prev));
    }
  }, []);

  const run = useCallback(async (...args: TArgs): Promise<TResult | undefined> => {
    if (inFlightRef.current) return undefined;
    inFlightRef.current = true;
    if (mountedRef.current) {
      setError(null);
      setPhase("loading");
    }
    try {
      const result = await actionRef.current(...args);
      if (mountedRef.current) {
        setPhase("success");
      }
      return result;
    } catch (err: any) {
      if (mountedRef.current) {
        setError(err?.message || "Action failed");
        setPhase("error");
      }
      throw err;
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setPhase("idle");
      }
    }
  }, []);

  return {
    phase,
    isLoading: phase === "loading",
    error,
    run,
    resetError,
  };
}
