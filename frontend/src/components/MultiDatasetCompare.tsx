import { useCallback, useEffect, useMemo, useState } from 'react';
import { Database, Loader2, RefreshCw } from 'lucide-react';
import ReactECharts from 'echarts-for-react';
import type { EChartsOption } from 'echarts';
import echarts from '@/lib/echartsCore';
import { compareDatasets, listDatasets } from '@/lib/api';
import type { Dataset } from '@/store/useAppStore';
import { useApiClient } from '@/auth/apiContext';

const MAX_COMPARE_DATASETS = 6;
const PALETTE = ['#E0A84E', '#5B9BF5', '#3FB984', '#D98841', '#E55A5A', '#6B7280'];

type CompareMode = 'sum' | 'mean';
type ChartStyle = 'bar' | 'line';

export default function MultiDatasetCompare() {
  const apiClient = useApiClient();
  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [categoryCol, setCategoryCol] = useState('');
  const [valueCol, setValueCol] = useState('');
  const [mode, setMode] = useState<CompareMode>('sum');
  const [style, setStyle] = useState<ChartStyle>('bar');
  const [categories, setCategories] = useState<string[]>([]);
  const [series, setSeries] = useState<{ name: string; data: number[] }[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDatasets = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await listDatasets(apiClient);
      setDatasets((response.datasets ?? []).filter(dataset => dataset.status === 'ready'));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '数据集列表加载失败');
    } finally {
      setLoading(false);
    }
  }, [apiClient]);

  useEffect(() => {
    void loadDatasets();
  }, [loadDatasets]);

  const selected = useMemo(
    () => selectedIds.map(id => datasets.find(dataset => dataset.file_id === id)).filter(Boolean) as Dataset[],
    [datasets, selectedIds],
  );

  const commonColumns = useMemo(() => {
    if (selected.length === 0) return [];
    return selected[0].columns.filter(column => selected.every(dataset => dataset.columns.includes(column)));
  }, [selected]);

  const numericColumns = commonColumns.filter(column =>
    selected.every(dataset => dataset.column_types[column] === 'numeric'),
  );

  useEffect(() => {
    if (!commonColumns.includes(categoryCol)) setCategoryCol('');
    if (!numericColumns.includes(valueCol)) setValueCol('');
  }, [categoryCol, commonColumns, numericColumns, valueCol]);

  useEffect(() => {
    if (selectedIds.length < 2 || !categoryCol || !valueCol) {
      setCategories([]);
      setSeries([]);
      return;
    }

    let cancelled = false;
    const run = async () => {
      setLoading(true);
      setError(null);
      try {
        const response = await compareDatasets(apiClient, {
          dataset_ids: selectedIds,
          category_col: categoryCol,
          value_col: valueCol,
          aggregation: mode,
        });
        if (!cancelled) {
          setCategories(response.categories);
          setSeries(response.series);
        }
      } catch (caught) {
        if (!cancelled) {
          setCategories([]);
          setSeries([]);
          setError(caught instanceof Error ? caught.message : '多数据集对比失败');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => { cancelled = true; };
  }, [apiClient, categoryCol, mode, selectedIds, valueCol]);

  const toggleDataset = (datasetId: string) => {
    setSelectedIds(current => {
      if (current.includes(datasetId)) return current.filter(id => id !== datasetId);
      if (current.length >= MAX_COMPARE_DATASETS) {
        setError(`最多选择 ${MAX_COMPARE_DATASETS} 个数据集`);
        return current;
      }
      setError(null);
      return [...current, datasetId];
    });
  };

  const option: EChartsOption | null = categories.length > 0 ? {
    backgroundColor: 'transparent',
    color: PALETTE,
    title: { text: `${valueCol} 对比`, left: 'center', textStyle: { color: '#EDEEF1', fontSize: 14 } },
    tooltip: { trigger: 'axis', backgroundColor: '#1C2026', borderColor: 'rgba(255,255,255,0.09)' },
    legend: { bottom: 0, textStyle: { color: '#A4AAB4' } },
    grid: { left: '8%', right: '5%', top: '15%', bottom: '15%' },
    xAxis: { type: 'category', data: categories, axisLabel: { color: '#A4AAB4' } },
    yAxis: { type: 'value', name: mode === 'mean' ? '均值' : '合计', axisLabel: { color: '#A4AAB4' } },
    series: series.map((item, index) => ({
      ...item,
      type: style,
      smooth: style === 'line',
      itemStyle: { color: PALETTE[index % PALETTE.length] },
    })),
  } : null;

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <span className="label-section">选择云端数据集</span>
          <p className="text-xs text-tertiary mt-1">选择 2 至 {MAX_COMPARE_DATASETS} 个列结构兼容的数据集</p>
        </div>
        <button onClick={() => void loadDatasets()} className="btn-secondary text-xs" disabled={loading}>
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> 刷新
        </button>
      </div>

      {error && <p className="text-xs text-error">{error}</p>}

      {datasets.length === 0 && !loading ? (
        <div className="data-card p-8 text-center">
          <Database className="w-8 h-8 text-quaternary mx-auto mb-2" />
          <p className="text-sm text-tertiary">暂无可对比的数据集，请先在首页上传文件</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {datasets.map(dataset => {
            const checked = selectedIds.includes(dataset.file_id);
            return (
              <label key={dataset.file_id} className={`data-card p-3 flex gap-3 cursor-pointer ${checked ? 'border-accent/50' : ''}`}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleDataset(dataset.file_id)}
                  className="mt-1 accent-accent"
                />
                <span className="min-w-0">
                  <span className="block text-sm text-primary truncate">{dataset.file_name}</span>
                  <span className="block text-xs text-tertiary">{dataset.row_count} 行 × {dataset.col_count} 列</span>
                </span>
              </label>
            );
          })}
        </div>
      )}

      {selected.length >= 2 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="text-xs text-tertiary">
            分组列
            <select value={categoryCol} onChange={event => setCategoryCol(event.target.value)} className="mt-1.5 w-full bg-surface-1 border border-subtle rounded-lg px-3 py-2 text-sm text-primary">
              <option value="">选择列</option>
              {commonColumns.map(column => <option key={column} value={column}>{column}</option>)}
            </select>
          </label>
          <label className="text-xs text-tertiary">
            数值列
            <select value={valueCol} onChange={event => setValueCol(event.target.value)} className="mt-1.5 w-full bg-surface-1 border border-subtle rounded-lg px-3 py-2 text-sm text-primary">
              <option value="">选择列</option>
              {numericColumns.map(column => <option key={column} value={column}>{column}</option>)}
            </select>
          </label>
        </div>
      )}

      <div className="flex gap-2">
        {(['sum', 'mean'] as CompareMode[]).map(value => (
          <button key={value} onClick={() => setMode(value)} className={`btn-tertiary text-xs ${mode === value ? 'text-accent' : ''}`}>
            {value === 'sum' ? '合计' : '均值'}
          </button>
        ))}
        {(['bar', 'line'] as ChartStyle[]).map(value => (
          <button key={value} onClick={() => setStyle(value)} className={`btn-tertiary text-xs ${style === value ? 'text-accent' : ''}`}>
            {value === 'bar' ? '柱状图' : '折线图'}
          </button>
        ))}
      </div>

      {loading && <div className="flex items-center justify-center gap-2 py-8 text-sm text-tertiary"><Loader2 className="w-4 h-4 animate-spin" />计算中…</div>}
      {option && !loading && (
        <div className="data-card p-4">
          <ReactECharts echarts={echarts} option={option} style={{ height: '400px' }} />
        </div>
      )}
    </div>
  );
}
