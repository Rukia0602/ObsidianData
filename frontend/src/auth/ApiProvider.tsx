import { useAuth } from '@clerk/clerk-react';
import { useMemo, type ReactNode } from 'react';
import { ApiClient } from '@/lib/apiClient';
import { ApiClientContext } from '@/auth/apiContext';

export function ApiProvider({ children }: { children: ReactNode }) {
  const { getToken } = useAuth();
  const client = useMemo(
    () => new ApiClient({ getToken: () => getToken() }),
    [getToken],
  );

  return <ApiClientContext.Provider value={client}>{children}</ApiClientContext.Provider>;
}
