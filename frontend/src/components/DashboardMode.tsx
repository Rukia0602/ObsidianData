/**
 * 交互看板 — 响应式网格 + 右侧配置抽屉
 */
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { LayoutDashboard, Plus, Settings2, Trash2, X } from 'lucide-react';
import type { ChartConfig, ChartType, ColumnTypes, RawDataRow } from '@/store/useAppStore';
import ChartConfigPanel from './ChartConfigPanel';
import EChartRenderer, { type EChartRendererHandle } from './EChartRenderer';
import { useChartSeries } from '@/hooks/useChartSeries';
import { fetchLayout, saveLayout } from '@/lib/api';
import { ApiError } from '@/lib/apiClient';
import { buildDefaultChartAxes, buildQuickPresets, type QuickPreset } from '@/lib/columnInference';
import { cn } from '@/lib/utils';
import type { ReportChart } from '@/components/PrintReport';
import { useApiClient } from '@/auth/apiContext';

const CHART_HEIGHT = 260;
const AUTO_PRESET_COUNT = 3;
const LAYOUT_VERSION = 2;

export interface DashboardChartItem {
  id: string;
  config: ChartConfig;
}

export interface DashboardModeHandle {
  getSnapshotState: () => { expected: number; snapshots: ReportChart[] };
}

interface Props {
  fileId: string;
  data: RawDataRow[];
  columns: string[];
  columnTypes: ColumnTypes;
  apiFilters: Record<string, Record<string, unknown>>;
}

const CHART_TYPE_LABELS: Record<ChartType, string> = {
  bar: '柱状图',
  line: '折线图',
  area: '面积图',
  pie: '饼图',
  scatter: '散点图',
  histogram: '直方图',
  heatmap: '热力图',
  boxplot: '箱线图',
  radar: '雷达图',
  funnel: '漏斗图',
};

function presetToConfig(preset: QuickPreset): ChartConfig {
  return {
    type: preset.type,
    x_col: preset.x,
    y_cols: preset.y,
    aggfunc: preset.aggfunc ?? 'mean',
    title: preset.label,
    palette: [],
    show_legend: true,
    show_tooltip: true,
    stacked: false,
    smooth: preset.type === 'line' || preset.type === 'area',
    show_x_labels: true,
    sort_by: preset.type === 'bar' ? 'value_desc' : 'none',
  };
}

function defaultConfig(columns: string[], columnTypes: ColumnTypes, data: RawDataRow[]): ChartConfig {
  const { x_col, y_cols } = buildDefaultChartAxes(columns, columnTypes, data);
  return {
    type: 'bar',
    x_col,
    y_cols: y_cols.slice(0, 1),
    aggfunc: 'mean',
    title: x_col && y_cols[0] ? `${x_col} × ${y_cols[0]}` : '新图表',
    palette: [],
    show_legend: true,
    show_tooltip: true,
    stacked: false,
    smooth: false,
    show_x_labels: true,
    sort_by: 'value_desc',
  };
}

function buildAutoCharts(columns: string[], columnTypes: ColumnTypes, data: RawDataRow[]): DashboardChartItem[] {
  const presets = buildQuickPresets(columns, columnTypes, data).slice(0, AUTO_PRESET_COUNT);
  if (presets.length === 0) return [];
  return presets.map(preset => ({
    id: `chart-${crypto.randomUUID()}`,
    config: presetToConfig(preset),
  }));
}

function chartTitle(config: ChartConfig): string {
  if (config.title?.trim()) return config.title;
  return CHART_TYPE_LABELS[config.type] ?? config.type;
}

function DashboardChartCell({
  fileId,
  config,
  apiFilters,
  data,
  chartRef,
}: {
  fileId: string;
  config: ChartConfig;
  apiFilters: Record<string, Record<string, unknown>>;
  data: RawDataRow[];
  chartRef: (instance: EChartRendererHandle | null) => void;
}) {
  const apiClient = useApiClient();
  const { series, loading, error } = useChartSeries(apiClient, fileId, config, apiFilters);
  return (
    <EChartRenderer
      ref={chartRef}
      data={data}
      config={config}
      height={CHART_HEIGHT}
      serverSeries={series}
      serverLoading={loading}
      serverError={error}
      serverManaged
    />
  );
}

const DashboardMode = forwardRef<DashboardModeHandle, Props>(function DashboardMode(
  { fileId, data, columns, columnTypes, apiFilters },
  ref,
) {
  const apiClient = useApiClient();
  const [charts, setCharts] = useState<DashboardChartItem[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [layoutReady, setLayoutReady] = useState(false);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const layoutLoadedRef = useRef<string | null>(null);
  const revisionRef = useRef(0);
  const chartRefs = useRef(new Map<string, EChartRendererHandle>());

  useImperativeHandle(ref, () => ({
    getSnapshotState() {
      const snapshots = charts.flatMap(chart => {
        const dataUrl = chartRefs.current.get(chart.id)?.getDataUrl();
        return dataUrl ? [{ id: chart.id, title: chartTitle(chart.config), dataUrl }] : [];
      });
      return { expected: charts.length, snapshots };
    },
  }), [charts]);

  useEffect(() => {
    if (!fileId || layoutLoadedRef.current === fileId) return;
    let cancelled = false;
    layoutLoadedRef.current = fileId;
    setLayoutReady(false);
    setLayoutError(null);
    fetchLayout(apiClient, fileId)
      .then(response => {
        if (cancelled) return;
        const remoteCharts = response.layout?.charts as DashboardChartItem[] | undefined;
        revisionRef.current = response.layout?.revision ?? 0;
        setCharts(remoteCharts?.length ? remoteCharts : buildAutoCharts(columns, columnTypes, data));
        setEditingId(null);
        setLayoutReady(true);
      })
      .catch(caught => {
        if (cancelled) return;
        setCharts(buildAutoCharts(columns, columnTypes, data));
        setLayoutError(caught instanceof Error ? caught.message : '仪表盘布局加载失败');
        setLayoutReady(true);
      });
    return () => { cancelled = true; };
  }, [apiClient, fileId, columns, columnTypes, data]);

  useEffect(() => {
    if (!fileId || !layoutReady || layoutLoadedRef.current !== fileId) return;
    const timer = setTimeout(async () => {
      try {
        const response = await saveLayout(apiClient, fileId, {
          schema_version: LAYOUT_VERSION,
          revision: revisionRef.current,
          charts,
        });
        revisionRef.current = response.layout?.revision ?? revisionRef.current;
        setLayoutError(null);
      } catch (caught) {
        if (caught instanceof ApiError && caught.status === 409) {
          try {
            const latest = await fetchLayout(apiClient, fileId);
            revisionRef.current = latest.layout?.revision ?? 0;
            setCharts((latest.layout?.charts as DashboardChartItem[] | undefined) ?? []);
            setLayoutError('布局已在另一处更新，已加载最新版本');
            return;
          } catch (refreshError) {
            setLayoutError(refreshError instanceof Error ? refreshError.message : '布局冲突恢复失败');
            return;
          }
        }
        setLayoutError(caught instanceof Error ? caught.message : '仪表盘布局保存失败');
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [apiClient, charts, fileId, layoutReady]);

  const editingChart = charts.find(c => c.id === editingId);

  const addChart = () => {
    const id = `chart-${Date.now()}`;
    const item: DashboardChartItem = { id, config: defaultConfig(columns, columnTypes, data) };
    setCharts(prev => [...prev, item]);
    setEditingId(id);
  };

  const removeChart = (id: string) => {
    setCharts(prev => prev.filter(c => c.id !== id));
    if (editingId === id) setEditingId(null);
  };

  const updateConfig = (id: string, config: ChartConfig) => {
    setCharts(prev => prev.map(c => (c.id === id ? { ...c, config } : c)));
  };

  return (
    <div className="relative">
      <div className="flex items-center justify-between mb-4">
        <div>
          <span className="label-section">交互看板</span>
          <p className="font-body text-xs text-tertiary mt-1">
            基于全量数据聚合，可增删图表、调整维度
          </p>
        </div>
        <button onClick={addChart} className="btn-secondary text-xs">
          <Plus className="w-3.5 h-3.5" />
          添加图表
        </button>
      </div>

      {layoutError && <p className="mb-3 text-xs text-warning">{layoutError}</p>}

      {charts.length === 0 ? (
        <div className="data-card min-h-[320px] flex flex-col items-center justify-center gap-4 p-8">
          <LayoutDashboard className="w-12 h-12 text-quaternary" />
          <p className="text-tertiary text-sm text-center">
            暂无图表，点击「添加图表」或等待系统根据数据自动推荐
          </p>
          <button onClick={addChart} className="btn-primary text-xs">
            <Plus className="w-4 h-4" />
            添加第一张图表
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {charts.map(chart => (
            <div
              key={chart.id}
              className={cn(
                'data-card rounded-xl overflow-hidden border transition-shadow min-h-[320px] flex flex-col',
                editingId === chart.id
                  ? 'border-accent/50'
                  : 'border-subtle',
              )}
            >
              <div className="flex items-center justify-between px-3 py-2 border-b border-subtle flex-shrink-0">
                <span className="text-xs text-secondary font-body truncate flex-1 mr-2">
                  {chartTitle(chart.config)}
                </span>
                <div className="flex items-center gap-1 flex-shrink-0">
                  <button
                    onClick={() => setEditingId(editingId === chart.id ? null : chart.id)}
                    className="p-1 rounded hover:bg-surface-3/40 text-tertiary hover:text-accent transition-colors"
                    title="配置图表"
                  >
                    <Settings2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => removeChart(chart.id)}
                    className="p-1 rounded hover:bg-error-subtle text-tertiary hover:text-error transition-colors"
                    title="删除图表"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <div className="p-2 flex-1">
                <DashboardChartCell
                  fileId={fileId}
                  config={chart.config}
                  apiFilters={apiFilters}
                  data={data}
                  chartRef={instance => {
                    if (instance) chartRefs.current.set(chart.id, instance);
                    else chartRefs.current.delete(chart.id);
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      )}

      {editingId && editingChart && (
        <>
          <div
            className="fixed inset-x-0 top-16 bottom-0 bg-canvas/80 z-40"
            onClick={() => setEditingId(null)}
            aria-hidden
          />
          <div className="fixed right-0 top-16 bottom-0 w-full max-w-sm z-[60] data-card border-l border-subtle shadow-2xl overflow-y-auto p-4 animate-fade-in">
            <div className="flex items-center justify-between mb-4 sticky top-0 bg-canvas/95 py-2 -mt-2">
              <span className="label-section">图表配置</span>
              <button
                onClick={() => setEditingId(null)}
                className="p-1 rounded hover:bg-surface-3/40 text-tertiary hover:text-primary"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-tertiary font-body mb-3 truncate">
              {chartTitle(editingChart.config)}
            </p>
            <ChartConfigPanel
              columns={columns}
              columnTypes={columnTypes}
              config={editingChart.config}
              onChange={(config) => updateConfig(editingId, config)}
            />
          </div>
        </>
      )}
    </div>
  );
});

export default DashboardMode;
