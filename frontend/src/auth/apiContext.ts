import { createContext, useContext } from 'react';
import type { ApiClient } from '@/lib/apiClient';

export const ApiClientContext = createContext<ApiClient | null>(null);

export function useApiClient() {
  const client = useContext(ApiClientContext);
  if (!client) {
    throw new Error('useApiClient 必须在 ApiProvider 内使用');
  }
  return client;
}
