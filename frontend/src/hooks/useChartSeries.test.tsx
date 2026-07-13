import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '@/lib/apiClient';
import type { ChartConfig } from '@/store/useAppStore';
import { useChartSeries } from './useChartSeries';

const api = vi.hoisted(() => ({
  fetchChartSeries: vi.fn(),
}));

vi.mock('@/lib/api', () => ({
  fetchChartSeries: api.fetchChartSeries,
}));

const client = {} as ApiClient;
const filters = { region: { values: ['East'] } };
const config: ChartConfig = {
  type: 'bar',
  x_col: 'region',
  y_cols: ['revenue'],
  aggfunc: 'sum',
  sort_by: 'value_desc',
  title: 'UI-only title',
  palette: ['#ffffff'],
  show_legend: false,
  show_tooltip: false,
  stacked: true,
  smooth: true,
  show_x_labels: false,
};

describe('useChartSeries', () => {
  beforeEach(() => {
    api.fetchChartSeries.mockReset();
  });

  it('sends only fields accepted by the backend chart-series contract', async () => {
    api.fetchChartSeries.mockResolvedValue({
      success: true,
      series: { ready: true, x: ['East'], series: [{ name: 'revenue', data: [42] }] },
    });

    const { result } = renderHook(() => useChartSeries(client, 'dataset-1', config, filters, 0));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(api.fetchChartSeries).toHaveBeenCalledWith(client, 'dataset-1', {
      type: 'bar',
      x_col: 'region',
      y_cols: ['revenue'],
      aggfunc: 'sum',
      sort_by: 'value_desc',
      filters,
    });
    expect(result.current.series?.x).toEqual(['East']);
  });

  it('exposes the backend error instead of returning an empty success result', async () => {
    api.fetchChartSeries.mockRejectedValue(new Error('聚合点数超过限制'));

    const { result } = renderHook(() => useChartSeries(client, 'dataset-1', config, filters, 0));

    await waitFor(() => expect(result.current.error).toBe('聚合点数超过限制'));
    expect(result.current.series).toBeNull();
    expect(result.current.loading).toBe(false);
  });
});
