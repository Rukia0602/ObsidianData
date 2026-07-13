import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChartSeriesPayload } from '@/lib/api';
import { fetchChartSeries } from '@/lib/api';
import type { ChartConfig } from '@/store/useAppStore';
import type { ApiClient } from '@/lib/apiClient';

export function useChartSeries(
  apiClient: ApiClient,
  fileId: string,
  config: ChartConfig,
  filters: Record<string, Record<string, unknown>>,
  debounceMs = 200,
) {
  const [series, setSeries] = useState<ChartSeriesPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const requestBody = useMemo(() => ({
    type: config.type,
    x_col: config.x_col,
    y_cols: config.y_cols,
    aggfunc: config.aggfunc,
    sort_by: config.sort_by,
    filters,
  }), [config.aggfunc, config.sort_by, config.type, config.x_col, config.y_cols, filters]);

  useEffect(() => {
    if (!fileId) return;
    const requestId = ++requestRef.current;
    setLoading(true);
    setError(null);

    const timer = setTimeout(async () => {
      try {
        const res = await fetchChartSeries(apiClient, fileId, requestBody);
        if (requestId !== requestRef.current) return;
        setSeries(res.success && res.series ? res.series : null);
      } catch (caught) {
        if (requestId === requestRef.current) {
          setSeries(null);
          setError(caught instanceof Error ? caught.message : '图表数据加载失败');
        }
      } finally {
        if (requestId === requestRef.current) setLoading(false);
      }
    }, debounceMs);

    return () => clearTimeout(timer);
  }, [apiClient, debounceMs, fileId, requestBody]);

  return { series, loading, error };
}
