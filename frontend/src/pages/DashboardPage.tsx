import { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAppStore, type ChartConfig, type ChartType, type RawDataRow } from '@/store/useAppStore';
import EChartRenderer, { type EChartRendererHandle } from '@/components/EChartRenderer';
import ChartConfigPanel from '@/components/ChartConfigPanel';
import DataFilterPanel, { type DataFilterState } from '@/components/DataFilterPanel';
import DataPreviewTable from '@/components/DataPreviewTable';
import DataTransformPanel from '@/components/DataTransformPanel';
import { useChartSeries } from '@/hooks/useChartSeries';
import MultiDatasetCompare from '@/components/MultiDatasetCompare';
import InsightPanel from '@/components/InsightPanel';
import AIInsightCard from '@/components/AIInsightCard';
import ActionTracker from '@/components/ActionTracker';
import PrintReport, { type ReportChart } from '@/components/PrintReport';
import type { DashboardModeHandle } from '@/components/DashboardMode';
import {
  LayoutDashboard, SlidersHorizontal, Grid3x3, GitCompare,
  Brain, ListChecks, Download, FileText, BarChart3, AlertCircle,
} from 'lucide-react';
import type { FilterMetaColumn } from '@/lib/api';
import { fetchActions, fetchDataset, fetchFilterMeta, fetchRawData, filterData } from '@/lib/api';
import { buildApiFilters } from '@/lib/dataFilters';

const DashboardMode = lazy(() => import('@/components/DashboardMode'));
import { buildDefaultChartAxes, buildQuickPresets } from '@/lib/columnInference';
import { clearLegacyLocalData, loadActiveDatasetId } from '@/lib/sessionStorage';
import { cn } from '@/lib/utils';
import { useApiClient } from '@/auth/apiContext';

type TabKey = 'explore' | 'dashboard' | 'compare' | 'ai' | 'actions';

const tabItems: { key: TabKey; icon: React.ReactNode; label: string }[] = [
  { key: 'explore', icon: <SlidersHorizontal className="w-4 h-4" />, label: '交互探索' },
  { key: 'dashboard', icon: <LayoutDashboard className="w-4 h-4" />, label: '仪表盘看板' },
  { key: 'compare', icon: <GitCompare className="w-4 h-4" />, label: '多数据集对比' },
  { key: 'ai', icon: <Brain className="w-4 h-4" />, label: '洞察分析' },
  { key: 'actions', icon: <ListChecks className="w-4 h-4" />, label: '行动计划' },
];

async function waitForReportImages(): Promise<void> {
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  const images = Array.from(document.querySelectorAll<HTMLImageElement>('.print-report img'));
  await Promise.all(images.map(async image => {
    if (!image.complete) {
      await new Promise<void>((resolve, reject) => {
        image.addEventListener('load', () => resolve(), { once: true });
        image.addEventListener('error', () => reject(new Error('报告图表快照加载失败')), { once: true });
      });
    }
    await image.decode();
  }));
}

export default function DashboardPage() {
  const navigate = useNavigate();
  const apiClient = useApiClient();
  const {
    fileInfo, insights, aiAnalysis, actions, error,
    rawData, columnTypes, rowCount, filteredRowCount,
    setFileInfo, setInsights, setAiAnalysis, setActions,
    setRawData, setColumnTypes, setFilteredData, setError,
  } = useAppStore();

  const exploreChartRef = useRef<EChartRendererHandle>(null);
  const dashboardModeRef = useRef<DashboardModeHandle>(null);

  const [tab, setTab] = useState<TabKey>('explore');
  const [filteredData, setLocalFiltered] = useState<RawDataRow[]>([]);
  const [showFilter, setShowFilter] = useState(true);
  const [showTransform, setShowTransform] = useState(false);
  const [reportCharts, setReportCharts] = useState<ReportChart[]>([]);

  // 图表配置
  const columns = Object.keys(columnTypes);
  const [chartConfig, setChartConfig] = useState<ChartConfig>({
    type: 'bar' as ChartType,
    x_col: '',
    y_cols: [],
    aggfunc: 'sum',
    title: '',
    palette: [],
    show_legend: true,
    show_tooltip: true,
    stacked: false,
    smooth: false,
    show_x_labels: true,
    sort_by: 'none',
  });
  const [sessionReady, setSessionReady] = useState(false);
  const [filterMeta, setFilterMeta] = useState<Record<string, FilterMetaColumn>>({});
  const [activeFilters, setActiveFilters] = useState<DataFilterState>({});
  const filterDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const apiFilters = useMemo(() => buildApiFilters(activeFilters), [activeFilters]);
  const { series: chartSeries, loading: chartLoading, error: chartError } = useChartSeries(
    apiClient,
    fileInfo?.file_id ?? '',
    chartConfig,
    apiFilters,
  );

  // 刷新后仅从 sessionStorage 读取数据集 ID，完整上下文来自服务端。
  useEffect(() => {
    let cancelled = false;
    clearLegacyLocalData();
    const state = useAppStore.getState();
    if (state.fileInfo) {
      setSessionReady(true);
      return () => { cancelled = true; };
    }

    const datasetId = loadActiveDatasetId();
    if (!datasetId) {
      setSessionReady(true);
      return () => { cancelled = true; };
    }

    fetchDataset(apiClient, datasetId)
      .then(detail => {
        if (cancelled) return;
        setFileInfo(detail.file_info);
        setAiAnalysis(detail.analysis ?? null);
        setInsights(detail.insights ?? null);
        setActions(detail.actions ?? []);
      })
      .catch(caught => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : '数据集恢复失败');
      })
      .finally(() => {
        if (!cancelled) setSessionReady(true);
      });
    return () => { cancelled = true; };
  }, [apiClient, setActions, setAiAnalysis, setError, setFileInfo, setInsights]);

  useEffect(() => {
    if (sessionReady && !fileInfo) navigate('/', { replace: true });
  }, [fileInfo, navigate, sessionReady]);

  // 加载持久化的行动计划
  useEffect(() => {
    if (!fileInfo?.file_id) return;
    let cancelled = false;

    fetchActions(apiClient, fileInfo.file_id)
      .then(res => {
        if (cancelled) return;
        if (res.success && res.actions) {
          setActions(res.actions);
        }
      })
      .catch(caught => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : '行动计划加载失败');
      });

    return () => { cancelled = true; };
  }, [apiClient, fileInfo?.file_id, setActions, setError]);

  // 分页加载预览数据 + 筛选元数据
  useEffect(() => {
    if (!fileInfo) return;
    let cancelled = false;

    Promise.all([
      fetchRawData(apiClient, fileInfo.file_id, { offset: 0, limit: 100 }),
      fetchFilterMeta(apiClient, fileInfo.file_id),
    ])
      .then(([data, meta]) => {
        if (cancelled) return;
        if (!data.success) {
          setError(data.error || '数据加载失败');
          return;
        }
        setError(null);
        if (data.data) setRawData(data.data, data.row_count);
        if (data.column_types) setColumnTypes(data.column_types);
        if (meta.success && meta.filter_meta) setFilterMeta(meta.filter_meta);
        const cols = data.columns as string[];
        const types = data.column_types ?? {};
        const rows = data.data ?? [];
        const { x_col, y_cols } = buildDefaultChartAxes(cols, types, rows);

        setChartConfig(prev => ({
          ...prev,
          x_col,
          y_cols,
          title: '',
        }));
      })
      .catch(() => {
        if (!cancelled) setError('网络请求失败，请检查后端服务');
      });

    return () => { cancelled = true; };
  }, [apiClient, fileInfo, setRawData, setColumnTypes, setError]);

  // 服务端筛选（防抖）
  const handleFiltersChange = useCallback((filters: DataFilterState) => {
    setActiveFilters(filters);
    if (!fileInfo) return;
    if (filterDebounceRef.current) clearTimeout(filterDebounceRef.current);
    filterDebounceRef.current = setTimeout(async () => {
      try {
        const res = await filterData(apiClient, fileInfo.file_id, { filters: buildApiFilters(filters), offset: 0, limit: 100 });
        if (res.success && res.data) {
          setLocalFiltered(res.data);
          setFilteredData(res.data, res.row_count);
        }
      } catch {
        setError('筛选请求失败');
      }
    }, 300);
  }, [apiClient, fileInfo, setFilteredData, setError]);

  useEffect(() => {
    setLocalFiltered(rawData);
    setFilteredData(rawData, rowCount);
  }, [rawData, rowCount, setFilteredData]);

  const quickPresets = useMemo(
    () => (rawData.length > 0 ? buildQuickPresets(columns, columnTypes, rawData) : []),
    [rawData, columns, columnTypes],
  );

  if (!sessionReady) {
    return null;
  }

  const exportPDF = async () => {
    if (!aiAnalysis && actions.length === 0) {
      setError('暂无报告内容，请先完成数据分析');
      return;
    }

    try {
      const snapshots: ReportChart[] = [];
      const exploreDataUrl = exploreChartRef.current?.getDataUrl();
      if (exploreDataUrl) {
        snapshots.push({ id: 'explore', title: chartConfig.title || '交互探索', dataUrl: exploreDataUrl });
      }

      if (tab !== 'dashboard') {
        setTab('dashboard');
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      }

      for (let attempt = 0; attempt < 20; attempt += 1) {
        const state = dashboardModeRef.current?.getSnapshotState();
        if (state && state.snapshots.length === state.expected) {
          snapshots.push(...state.snapshots);
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 250));
        if (attempt === 19) {
          throw new Error('仪表盘图表尚未全部渲染，打印已取消');
        }
      }

      setReportCharts(snapshots);
      await waitForReportImages();
      window.print();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '打印报告失败');
    }
  };

  // 图表导出为图片（仅导出交互探索区当前图表）
  const exportChartImage = () => {
    const ok = exploreChartRef.current?.exportImage(chartConfig.title || 'chart');
    if (!ok) setError('图表导出失败，请确认图表已渲染');
  };

  return (
    <>
      <PrintReport charts={reportCharts} />
      <div className="no-print min-h-[100dvh] px-3 pb-16 pt-24 sm:px-6">
      <div className="mx-auto w-full min-w-0 max-w-7xl">
        {/* Header */}
        <header
          data-testid="dashboard-page-header"
          className="mb-6 flex flex-col items-stretch gap-4 animate-fade-in sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex min-w-0 items-center gap-3 sm:gap-4">
            <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-accent shadow-[0_2px_12px_rgba(168,85,247,0.3)]">
              <BarChart3 className="w-5 h-5 text-white" strokeWidth={2.2} />
            </div>
            <div className="min-w-0">
              <span
                className="block truncate font-body text-xs font-medium text-accent"
                title={fileInfo?.file_name || 'DASHBOARD'}
              >
                {fileInfo?.file_name || 'DASHBOARD'}
              </span>
              <h2 className="font-display text-2xl text-primary tracking-tight mt-0.5 font-semibold">
                数据探索
              </h2>
            </div>
          </div>
          <div
            data-testid="dashboard-header-actions"
            className="flex w-full flex-wrap gap-2 sm:w-auto sm:justify-end"
          >
            <button onClick={exportChartImage} className="btn-secondary max-w-full flex-none whitespace-nowrap text-xs">
              <Download className="w-3.5 h-3.5" /> 导出图表
            </button>
            <button onClick={() => void exportPDF()} className="btn-secondary max-w-full flex-none whitespace-nowrap text-xs">
              <FileText className="w-3.5 h-3.5" /> 导出报告
            </button>
          </div>
        </header>

        {error && (
          <div className="mb-4 flex items-center gap-2.5 px-4 py-3 rounded-lg bg-error-subtle border border-error/25 animate-fade-in">
            <AlertCircle className="w-4 h-4 text-error flex-shrink-0" />
            <span className="min-w-0 break-words font-body text-xs text-error">{error}</span>
          </div>
        )}

        {/* Tab navigation */}
        <div className="-mx-3 mb-6 flex max-w-[100vw] gap-1 overflow-x-auto border-b border-subtle px-3 animate-fade-in-down sm:mx-0 sm:px-0">
          {tabItems.map(t => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={cn(
                'relative flex items-center gap-2 whitespace-nowrap px-3 py-3 font-body text-sm transition-colors sm:px-4',
                tab === t.key ? 'text-primary font-medium' : 'text-tertiary hover:text-secondary'
              )}
            >
              {t.icon}
              {t.label}
              {tab === t.key && <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-accent" />}
            </button>
          ))}
        </div>

        {/* 交互探索 */}
        {tab === 'explore' && (
          <section
            aria-label="交互探索工作区"
            data-testid="dashboard-explore-layout"
            className="flex min-w-0 flex-col gap-4 animate-fade-in lg:flex-row"
          >
            {/* 左侧控制区 */}
            <aside
              aria-label="探索控制面板"
              data-testid="dashboard-explore-sidebar"
              className="w-full space-y-4 lg:w-72 lg:flex-shrink-0"
            >
              {showFilter && (
                <div className="data-card p-4">
                  <DataFilterPanel
                    columns={columns}
                    columnTypes={columnTypes}
                    filterMeta={filterMeta}
                    onFiltersChange={handleFiltersChange}
                  />
                </div>
              )}

              <div className="data-card p-4">
                <ChartConfigPanel
                  columns={columns}
                  columnTypes={columnTypes}
                  config={chartConfig}
                  onChange={setChartConfig}
                />
              </div>

              {/* 数据转换面板 */}
              <div className="data-card p-4">
                <button
                  onClick={() => setShowTransform(!showTransform)}
                  className="flex items-center gap-2 w-full"
                >
                  <Grid3x3 className="w-3.5 h-3.5 text-accent" />
                  <span className="label-section">数据透视 / 计算列</span>
                </button>
                {showTransform && (
                  <div className="mt-3">
                    <DataTransformPanel />
                  </div>
                )}
              </div>

              <button
                onClick={() => setShowFilter(!showFilter)}
                className="btn-tertiary text-xs"
              >
                {showFilter ? '隐藏' : '显示'}筛选面板
              </button>
            </aside>

            {/* 右侧图表区 */}
            <section
              aria-label="探索结果"
              data-testid="dashboard-explore-content"
              className="min-w-0 flex-1 space-y-4"
            >
              {quickPresets.length > 0 && (
                <div className="data-card p-3">
                  <span className="label-section block mb-2 text-accent">快捷分析</span>
                  <div className="flex flex-wrap gap-2">
                    {quickPresets.map((p) => (
                      <button
                        key={p.label}
                        onClick={() => setChartConfig(prev => ({
                          ...prev,
                          type: p.type,
                          x_col: p.x || prev.x_col,
                          y_cols: p.y,
                          aggfunc: p.aggfunc || prev.aggfunc,
                          sort_by: 'value_desc' as const,
                          title: p.label,
                        }))}
                        className="max-w-full break-words rounded-lg border border-subtle bg-surface-3 px-3 py-1.5 text-left font-body text-xs text-secondary transition-colors hover:border-accent/40 hover:bg-accent-subtle hover:text-accent"
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="data-card p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="label-section">
                    {filteredRowCount} 行{filteredRowCount > filteredData.length ? `（预览 ${filteredData.length} 行）` : ''}
                  </span>
                  <span className="text-xs text-tertiary font-mono">{chartConfig.type.toUpperCase()}</span>
                </div>
                <EChartRenderer
                  ref={exploreChartRef}
                  data={filteredData}
                  config={chartConfig}
                  height={420}
                  serverSeries={chartSeries}
                  serverLoading={chartLoading}
                  serverError={chartError}
                  serverManaged
                />
              </div>

              {fileInfo && (
                <DataPreviewTable
                  fileId={fileInfo.file_id}
                  columns={columns}
                  columnTypes={columnTypes}
                  totalRows={filteredRowCount}
                  activeFilters={activeFilters}
                />
              )}
            </section>
          </section>
        )}

        {/* 仪表盘看板 */}
        {tab === 'dashboard' && (
          <div className="animate-fade-in">
            <section>
              <Suspense fallback={
                <div className="flex items-center justify-center py-16 text-secondary text-sm">交互看板加载中…</div>
              }>
                <DashboardMode
                  ref={dashboardModeRef}
                  fileId={fileInfo?.file_id ?? ''}
                  data={filteredData}
                  columns={columns}
                  columnTypes={columnTypes}
                  apiFilters={apiFilters}
                />
              </Suspense>
            </section>
          </div>
        )}

        {/* 多数据集对比 */}
        {tab === 'compare' && (
          <div className="max-w-4xl mx-auto animate-fade-in">
            <MultiDatasetCompare />
          </div>
        )}

        {/* 洞察分析 */}
        {tab === 'ai' && (
          <div className="max-w-4xl mx-auto animate-fade-in">
            <AIInsightCard analysis={aiAnalysis} />
            <div className="mt-6">
              <InsightPanel insights={insights} />
            </div>
          </div>
        )}

        {/* 行动计划 */}
        {tab === 'actions' && (
          <div className="max-w-4xl mx-auto animate-fade-in">
            <ActionTracker />
          </div>
        )}
      </div>
    </div>
    </>
  );
}
