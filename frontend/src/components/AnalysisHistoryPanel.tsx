import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Clock, History, Loader2, RotateCcw, Trash2, X } from 'lucide-react';
import { deleteDataset, fetchDataset, listDatasets } from '@/lib/api';
import { saveActiveDatasetId } from '@/lib/sessionStorage';
import { useAppStore, type Dataset } from '@/store/useAppStore';
import { useApiClient } from '@/auth/apiContext';

function formatRelativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  return new Date(iso).toLocaleDateString('zh-CN');
}

export default function AnalysisHistoryPanel() {
  const navigate = useNavigate();
  const apiClient = useApiClient();
  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [loading, setLoading] = useState(true);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showClearConfirm, setShowClearConfirm] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await listDatasets(apiClient);
      setDatasets(response.datasets ?? []);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '分析记录加载失败');
    } finally {
      setLoading(false);
    }
  }, [apiClient]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleRestore = async (dataset: Dataset) => {
    setRestoringId(dataset.file_id);
    setError(null);
    try {
      const detail = await fetchDataset(apiClient, dataset.file_id);
      const state = useAppStore.getState();
      state.setFileInfo(detail.file_info);
      state.setInsights(detail.insights ?? null);
      state.setAiAnalysis(detail.analysis ?? null);
      state.setActions(detail.actions ?? []);
      state.setError(null);
      saveActiveDatasetId(dataset.file_id);
      navigate('/dashboard');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '分析记录恢复失败');
    } finally {
      setRestoringId(null);
    }
  };

  const handleDelete = async (datasetId: string) => {
    setDeletingId(datasetId);
    setError(null);
    try {
      await deleteDataset(apiClient, datasetId);
      setDatasets(current => current.filter(dataset => dataset.file_id !== datasetId));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '数据集删除失败');
    } finally {
      setDeletingId(null);
    }
  };

  const confirmClearAll = async () => {
    setError(null);
    try {
      for (const dataset of datasets) {
        await deleteDataset(apiClient, dataset.file_id);
      }
      setDatasets([]);
      setShowClearConfirm(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '部分数据集删除失败');
      await refresh();
    }
  };

  return (
    <div className="mt-12 animate-fade-in-up stagger-4">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <History className="w-4 h-4 text-accent" />
          <span className="label-section">云端分析记录</span>
          {datasets.length > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-accent-subtle text-accent text-xs font-body">
              {datasets.length}
            </span>
          )}
        </div>
        {datasets.length > 0 && (
          <button
            onClick={() => setShowClearConfirm(true)}
            className="text-xs text-tertiary hover:text-error font-body flex items-center gap-1 transition-colors"
          >
            <X className="w-3 h-3" /> 清空全部
          </button>
        )}
      </div>

      {error && <p className="mb-3 text-xs text-error font-body">{error}</p>}

      {loading ? (
        <div className="data-card px-4 py-8 flex items-center justify-center gap-2 text-tertiary text-sm">
          <Loader2 className="w-4 h-4 animate-spin" /> 加载分析记录…
        </div>
      ) : datasets.length === 0 ? (
        <div className="data-card px-4 py-8 text-center">
          <History className="w-8 h-8 text-quaternary mx-auto mb-2" />
          <p className="text-sm text-tertiary font-body">暂无分析记录</p>
        </div>
      ) : (
        <div className="space-y-2">
          {datasets.map(dataset => (
            <div key={dataset.file_id} className="data-card px-4 py-3 flex items-start gap-3">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-body text-sm text-primary font-medium truncate">
                    {dataset.file_name}
                  </span>
                  <span className="text-xs text-tertiary font-mono">
                    {dataset.row_count} × {dataset.col_count}
                  </span>
                </div>
                <div className="flex items-center gap-1 mt-1 text-xs text-tertiary font-body">
                  <Clock className="w-3 h-3" /> {formatRelativeTime(dataset.created_at)}
                </div>
                {dataset.summary && (
                  <p className="mt-1.5 text-xs text-secondary font-body line-clamp-2">
                    {dataset.summary}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                <button
                  onClick={() => void handleRestore(dataset)}
                  disabled={restoringId === dataset.file_id}
                  className="btn-secondary text-xs py-1.5 px-2.5"
                >
                  {restoringId === dataset.file_id
                    ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    : <RotateCcw className="w-3.5 h-3.5" />}
                  恢复
                </button>
                <button
                  onClick={() => void handleDelete(dataset.file_id)}
                  disabled={deletingId === dataset.file_id}
                  className="p-1.5 rounded-lg hover:bg-error-subtle text-tertiary hover:text-error"
                  aria-label={`删除 ${dataset.file_name}`}
                >
                  {deletingId === dataset.file_id
                    ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    : <Trash2 className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {showClearConfirm && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <button
            className="absolute inset-0 bg-canvas/80"
            onClick={() => setShowClearConfirm(false)}
            aria-label="关闭确认框"
          />
          <div className="relative glass-elevated rounded-2xl shadow-2xl max-w-sm w-full border border-line">
            <div className="px-6 py-5">
              <h3 className="label-section mb-2">删除全部云端数据</h3>
              <p className="text-sm text-tertiary font-body">
                将永久删除全部源文件、分析结果、布局和行动计划，且无法恢复。
              </p>
            </div>
            <div className="flex justify-end gap-2 px-6 py-4 border-t border-subtle">
              <button onClick={() => setShowClearConfirm(false)} className="btn-secondary text-sm">取消</button>
              <button
                onClick={() => void confirmClearAll()}
                className="text-sm px-4 py-2 rounded-lg bg-error-subtle text-error border border-error/25"
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
