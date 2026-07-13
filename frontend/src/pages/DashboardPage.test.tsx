import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '@/lib/apiClient';
import { saveActiveDatasetId } from '@/lib/sessionStorage';
import { useAppStore, type ActionPlan, type AiAnalysis, type FileInfo } from '@/store/useAppStore';
import DashboardPage from './DashboardPage';

const api = vi.hoisted(() => ({
  fetchActions: vi.fn(),
  fetchDataset: vi.fn(),
  fetchFilterMeta: vi.fn(),
  fetchRawData: vi.fn(),
  filterData: vi.fn(),
}));
const dashboardSnapshots = vi.hoisted(() => vi.fn());
const client = {} as ApiClient;

vi.mock('@/lib/api', () => ({
  fetchActions: api.fetchActions,
  fetchDataset: api.fetchDataset,
  fetchFilterMeta: api.fetchFilterMeta,
  fetchRawData: api.fetchRawData,
  filterData: api.filterData,
}));

vi.mock('@/auth/apiContext', () => ({
  useApiClient: () => client,
}));

vi.mock('@/hooks/useChartSeries', () => ({
  useChartSeries: () => ({ series: null, loading: false, error: null }),
}));

vi.mock('@/components/EChartRenderer', async () => ({
  default: React.forwardRef(function ChartMock(_props, ref) {
    React.useImperativeHandle(ref, () => ({
      getDataUrl: () => 'data:image/png;base64,explore',
      exportImage: () => true,
    }));
    return <div>explore-chart</div>;
  }),
}));

vi.mock('@/components/DashboardMode', async () => ({
  default: React.forwardRef(function DashboardMock(_props, ref) {
    React.useImperativeHandle(ref, () => ({
      getSnapshotState: dashboardSnapshots,
    }));
    return <div>dashboard-mode</div>;
  }),
}));

vi.mock('@/components/PrintReport', () => ({
  default: ({ charts }: { charts: { id: string; title: string; dataUrl: string }[] }) => (
    <div className="print-report">
      {charts.map(chart => <img key={chart.id} src={chart.dataUrl} alt={chart.title} />)}
    </div>
  ),
}));

vi.mock('@/components/ChartConfigPanel', () => ({ default: () => <div>chart-config</div> }));
vi.mock('@/components/DataFilterPanel', () => ({ default: () => <div>data-filter</div> }));
vi.mock('@/components/DataPreviewTable', () => ({ default: () => <div>data-preview</div> }));
vi.mock('@/components/DataTransformPanel', () => ({ default: () => <div>data-transform</div> }));
vi.mock('@/components/MultiDatasetCompare', () => ({ default: () => <div>compare</div> }));
vi.mock('@/components/InsightPanel', () => ({ default: () => <div>insights</div> }));
vi.mock('@/components/AIInsightCard', () => ({ default: () => <div>analysis</div> }));
vi.mock('@/components/ActionTracker', () => ({ default: () => <div>actions</div> }));

const fileInfo: FileInfo = {
  file_id: 'dataset-history',
  file_name: 'history.csv',
  row_count: 1,
  col_count: 2,
  file_size: 24,
  columns: ['region', 'revenue'],
};

const action: ActionPlan = {
  id: 'action-1',
  category: 'growth',
  title: 'Follow up',
  description: 'Investigate revenue',
  owner: 'analyst',
  deadline: '2026-07-20',
  measurable_kpi: 'revenue',
  priority: 'high',
  steps: [{ id: 'step-1', label: 'Review', completed: false }],
  created_at: '2026-07-13T00:00:00Z',
  status: 'pending',
  progress: 0,
  revision: 1,
};

const analysis: AiAnalysis = {
  summary: 'Revenue is growing.',
  findings: [],
  recommendations: [],
  action_plans: [action],
  generated_at: '2026-07-13T00:00:00Z',
};

function renderDashboard() {
  return render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <Routes>
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/" element={<div>upload-page</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('DashboardPage migration flows', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    useAppStore.getState().reset();
    api.fetchActions.mockReset().mockResolvedValue({ success: true, actions: [action] });
    api.fetchDataset.mockReset();
    api.fetchFilterMeta.mockReset().mockResolvedValue({
      success: true,
      column_types: { region: 'category', revenue: 'numeric' },
      filter_meta: {},
    });
    api.fetchRawData.mockReset().mockResolvedValue({
      success: true,
      columns: ['region', 'revenue'],
      column_types: { region: 'category', revenue: 'numeric' },
      row_count: 1,
      data: [{ region: 'East', revenue: 42 }],
    });
    api.filterData.mockReset();
    dashboardSnapshots.mockReset();
  });

  it('restores analysis, insights, and actions from the server using the active dataset ID', async () => {
    saveActiveDatasetId('dataset-history');
    api.fetchDataset.mockResolvedValue({
      success: true,
      file_info: fileInfo,
      insights: { revenue: 42 },
      analysis,
      actions: [action],
      layout: null,
    });

    renderDashboard();

    expect(await screen.findByText('history.csv')).toBeTruthy();
    expect(api.fetchDataset).toHaveBeenCalledWith(client, 'dataset-history');
    await waitFor(() => {
      const state = useAppStore.getState();
      expect(state.fileInfo).toEqual(fileInfo);
      expect(state.insights).toEqual({ revenue: 42 });
      expect(state.aiAnalysis).toEqual(analysis);
      expect(state.actions).toEqual([action]);
    });
  });

  it('stacks the explore workspace and wraps header actions on narrow screens', async () => {
    useAppStore.setState({ fileInfo });

    renderDashboard();

    const header = await screen.findByTestId('dashboard-page-header');
    const headerActions = screen.getByTestId('dashboard-header-actions');
    const exploreLayout = screen.getByTestId('dashboard-explore-layout');
    const sidebar = screen.getByTestId('dashboard-explore-sidebar');
    const content = screen.getByTestId('dashboard-explore-content');

    expect(header.classList.contains('flex-col')).toBe(true);
    expect(header.classList.contains('sm:flex-row')).toBe(true);
    expect(headerActions.classList.contains('flex-wrap')).toBe(true);
    expect(headerActions.classList.contains('w-full')).toBe(true);
    expect(exploreLayout.classList.contains('flex-col')).toBe(true);
    expect(exploreLayout.classList.contains('lg:flex-row')).toBe(true);
    expect(sidebar.classList.contains('w-full')).toBe(true);
    expect(sidebar.classList.contains('lg:w-72')).toBe(true);
    expect(content.classList.contains('min-w-0')).toBe(true);
  });

  it('waits for every dashboard snapshot and report image decode before printing', async () => {
    let resolveDashboardImage!: () => void;
    const dashboardImageReady = new Promise<void>(resolve => {
      resolveDashboardImage = resolve;
    });
    const decode = vi.fn(function decodeImage(this: HTMLImageElement) {
      return this.alt === 'Dashboard chart' ? dashboardImageReady : Promise.resolve();
    });
    Object.defineProperty(HTMLImageElement.prototype, 'decode', {
      value: decode,
      configurable: true,
    });
    vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
    const print = vi.fn();
    Object.defineProperty(window, 'print', { value: print, configurable: true });

    useAppStore.setState({ fileInfo, aiAnalysis: analysis, actions: [action] });
    dashboardSnapshots
      .mockReturnValueOnce({ snapshots: [], expected: 1 })
      .mockReturnValue({
        snapshots: [{ id: 'dashboard-1', title: 'Dashboard chart', dataUrl: 'data:image/png;base64,dashboard' }],
        expected: 1,
      });

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /导出报告/ }));

    await waitFor(() => expect(dashboardSnapshots).toHaveBeenCalledTimes(2), { timeout: 1_500 });
    await waitFor(() => expect(decode).toHaveBeenCalledTimes(2));
    expect(print).not.toHaveBeenCalled();

    resolveDashboardImage();
    await waitFor(() => expect(print).toHaveBeenCalledOnce());
  });
});
