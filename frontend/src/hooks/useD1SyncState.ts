import { useCallback, useEffect, useRef, useState } from "react";
import { mockEngine } from "../services/mockEngine";

export interface D1SyncHookState {
  isLoading: boolean;
  isSyncing: boolean;
  hasSyncedOnce: boolean;
  error: string | null;
  retry: () => void;
}

/**
 * Triggers a fresh backend sync whenever a page mounts (deduplicated by mockEngine),
 * tracks loading and error states safely across unmounts, and exposes a Retry action.
 */
export function useD1SyncState(onUpdate?: () => void): D1SyncHookState {
  const [syncState, setSyncState] = useState(() => mockEngine.getSyncState());
  const [mountPending, setMountPending] = useState(() => !mockEngine.getSyncState().hasSyncedOnce);
  const mountedRef = useRef(true);
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;

  const runSync = useCallback((force = true) => {
    if (!mockEngine.getSyncState().hasSyncedOnce) {
      setMountPending(true);
    }
    void mockEngine.syncWithD1(force).finally(() => {
      if (!mountedRef.current) return;
      setSyncState(mockEngine.getSyncState());
      setMountPending(false);
      onUpdateRef.current?.();
    });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    onUpdateRef.current?.();
    const unsub = mockEngine.subscribe(() => {
      if (!mountedRef.current) return;
      setSyncState(mockEngine.getSyncState());
      onUpdateRef.current?.();
    });
    runSync(true);
    return () => {
      mountedRef.current = false;
      unsub();
    };
  }, [runSync]);

  return {
    isLoading: mountPending || (!syncState.hasSyncedOnce && syncState.isSyncing),
    isSyncing: syncState.isSyncing,
    hasSyncedOnce: syncState.hasSyncedOnce,
    error: syncState.lastSyncError,
    retry: () => runSync(true),
  };
}
