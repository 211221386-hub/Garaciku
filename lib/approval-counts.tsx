import { createContext, useCallback, useContext, useEffect, useState, type PropsWithChildren } from 'react';
import { AppState } from 'react-native';
import { apiClient, type ApprovalCounts } from '@/lib/api';
import { getSession } from '@/lib/auth';

type ApprovalCountsContextValue = {
  counts: ApprovalCounts | null;
  error: string | null;
  refresh: () => Promise<void>;
};

const ApprovalCountsContext = createContext<ApprovalCountsContextValue | null>(null);

export function ApprovalCountsProvider({ children }: PropsWithChildren) {
  const canApprove = [1, 2].includes(getSession()?.user.role ?? 0);
  const [counts, setCounts] = useState<ApprovalCounts | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!canApprove) return;
    try {
      setCounts(await apiClient.approvals.getCounts());
      setError(null);
    } catch (refreshError) {
      setError(refreshError instanceof Error ? refreshError.message : 'Gagal memuat jumlah approval.');
    }
  }, [canApprove]);

  useEffect(() => {
    if (!canApprove) return;

    const initialRefresh = setTimeout(() => { void refresh(); }, 0);
    const interval = setInterval(() => {
      if (AppState.currentState === 'active') void refresh();
    }, 30_000);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });

    return () => {
      clearTimeout(initialRefresh);
      clearInterval(interval);
      subscription.remove();
    };
  }, [canApprove, refresh]);

  return (
    <ApprovalCountsContext.Provider value={{ counts, error, refresh }}>
      {children}
    </ApprovalCountsContext.Provider>
  );
}

export function useApprovalCounts() {
  const context = useContext(ApprovalCountsContext);
  if (!context) throw new Error('useApprovalCounts must be used within ApprovalCountsProvider.');
  return context;
}
