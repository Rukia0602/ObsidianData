import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '@/lib/apiClient';
import type { Dataset } from '@/store/useAppStore';
import MultiDatasetCompare from './MultiDatasetCompare';

const api = vi.hoisted(() => ({
  compareDatasets: vi.fn(),
  listDatasets: vi.fn(),
}));
const client = {} as ApiClient;

vi.mock('@/lib/api', () => ({
  compareDatasets: api.compareDatasets,
  listDatasets: api.listDatasets,
}));

vi.mock('@/auth/apiContext', () => ({
  useApiClient: () => client,
}));

vi.mock('@/lib/echartsCore', () => ({ default: {} }));
vi.mock('echarts-for-react', () => ({
  default: ({ option }: { option: unknown }) => <div data-testid="compare-chart">{JSON.stringify(option)}</div>,
}));

function dataset(fileId: string, fileName: string): Dataset {
  return {
    file_id: fileId,
    file_name: fileName,
    row_count: 10,
    col_count: 2,
    file_size: 100,
    columns: ['region', 'revenue'],
    column_types: { region: 'category', revenue: 'numeric' },
    status: 'ready',
    created_at: '2026-07-13T00:00:00Z',
  };
}

describe('MultiDatasetCompare', () => {
  beforeEach(() => {
    api.listDatasets.mockReset();
    api.compareDatasets.mockReset();
    api.listDatasets.mockResolvedValue({
      success: true,
      datasets: [dataset('dataset-a', 'North.csv'), dataset('dataset-b', 'South.csv')],
    });
    api.compareDatasets.mockResolvedValue({
      success: true,
      categories: ['East'],
      series: [
        { name: 'North.csv', data: [10] },
        { name: 'South.csv', data: [20] },
      ],
    });
  });

  it('calls the exact server-side compare endpoint after two compatible datasets are configured', async () => {
    render(<MultiDatasetCompare />);

    expect(await screen.findByText('North.csv')).toBeTruthy();
    const checkboxes = screen.getAllByRole('checkbox');
    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[1]);

    const selects = await screen.findAllByRole('combobox');
    fireEvent.change(selects[0], { target: { value: 'region' } });
    fireEvent.change(selects[1], { target: { value: 'revenue' } });

    await waitFor(() => {
      expect(api.compareDatasets).toHaveBeenCalledWith(client, {
        dataset_ids: ['dataset-a', 'dataset-b'],
        category_col: 'region',
        value_col: 'revenue',
        aggregation: 'sum',
      });
    });
    expect((await screen.findByTestId('compare-chart')).textContent).toContain('North.csv');
  });
});
