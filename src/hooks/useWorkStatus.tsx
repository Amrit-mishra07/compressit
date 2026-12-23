import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

const HAS_SUCCESS_STORAGE_KEY = 'compressit_has_success';

function readStoredSuccessFlag(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(HAS_SUCCESS_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeStoredSuccessFlag(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(HAS_SUCCESS_STORAGE_KEY, '1');
    }
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export interface WorkStatusContextValue {
  activeCount: number;
  isBusy: boolean;
  reportWorkStart: () => void;
  reportWorkEnd: () => void;
  setWorkActive: (key: string, active: boolean) => void;
  hasCompletedSuccess: boolean;
  markCompressionSuccess: () => void;
}

const DEFAULT_CONTEXT: WorkStatusContextValue = {
  activeCount: 0,
  isBusy: false,
  reportWorkStart: () => undefined,
  reportWorkEnd: () => undefined,
  setWorkActive: () => undefined,
  hasCompletedSuccess: false,
  markCompressionSuccess: () => undefined,
};

const WorkStatusContext = createContext<WorkStatusContextValue>(DEFAULT_CONTEXT);

export interface WorkStatusProviderProps {
  children: ReactNode;
}

export function WorkStatusProvider({ children }: WorkStatusProviderProps) {
  const manualCountRef = useRef(0);
  const activeKeysRef = useRef<Set<string>>(new Set());
  const [activeCount, setActiveCount] = useState(0);
  const [hasCompletedSuccess, setHasCompletedSuccess] = useState<boolean>(readStoredSuccessFlag);

  const syncCount = useCallback(() => {
    setActiveCount(manualCountRef.current + activeKeysRef.current.size);
  }, []);

  const reportWorkStart = useCallback(() => {
    manualCountRef.current += 1;
    syncCount();
  }, [syncCount]);

  const reportWorkEnd = useCallback(() => {
    manualCountRef.current = Math.max(0, manualCountRef.current - 1);
    syncCount();
  }, [syncCount]);

  const setWorkActive = useCallback(
    (key: string, active: boolean) => {
      const keys = activeKeysRef.current;
      const hadKey = keys.has(key);
      if (active && !hadKey) {
        keys.add(key);
        syncCount();
      } else if (!active && hadKey) {
        keys.delete(key);
        syncCount();
      }
    },
    [syncCount],
  );

  const markCompressionSuccess = useCallback(() => {
    setHasCompletedSuccess((prev) => {
      if (!prev) {
        writeStoredSuccessFlag();
      }
      return true;
    });
  }, []);

  const value = useMemo<WorkStatusContextValue>(
    () => ({
      activeCount,
      isBusy: activeCount > 0,
      reportWorkStart,
      reportWorkEnd,
      setWorkActive,
      hasCompletedSuccess,
      markCompressionSuccess,
    }),
    [
      activeCount,
      reportWorkStart,
      reportWorkEnd,
      setWorkActive,
      hasCompletedSuccess,
      markCompressionSuccess,
    ],
  );

  return <WorkStatusContext.Provider value={value}>{children}</WorkStatusContext.Provider>;
}

export function useWorkStatus(): WorkStatusContextValue {
  return useContext(WorkStatusContext);
}
