import { useNavigate } from 'react-router-dom';
import AnalysisHistoryPanel from '@/components/AnalysisHistoryPanel';
import FileDrop from '@/components/FileDrop';
import { createSampleDataset, processData } from '@/lib/api';
import { BRAND_NAME, BRAND_TAGLINE } from '@/lib/brand';
import { saveActiveDatasetId } from '@/lib/sessionStorage';
import { useAppStore } from '@/store/useAppStore';
import type { FileInfo } from '@/store/useAppStore';
import { ArrowRight, Database, Sparkles, Activity, AlertCircle } from 'lucide-react';
import { useApiClient } from '@/auth/apiContext';

export default function UploadPage() {
  const navigate = useNavigate();
  const apiClient = useApiClient();
  const {
    fileInfo, loading, error, setLoading, setInsights, setError,
    setFileInfo, setAiAnalysis, setActions,
  } = useAppStore();

  const runAnalysis = async (info: FileInfo) => {
    setLoading(true);
    setError(null);
    try {
      const result = await processData(apiClient, info.file_id);
      if (!result.analysis) {
        throw new Error('处理结果缺少分析数据');
      }

      setFileInfo(result.file_info ?? info);
      setInsights(result.insights ?? null);
      setAiAnalysis(result.analysis);
      setActions(result.actions ?? result.analysis.action_plans ?? []);
      saveActiveDatasetId(info.file_id);
      navigate('/dashboard');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '洞察分析失败');
    } finally {
      setLoading(false);
    }
  };

  const handleGenerate = async (fileId: string) => {
    const info = useAppStore.getState().fileInfo;
    if (!info || info.file_id !== fileId) {
      setError('数据集上下文已失效，请重新上传');
      return;
    }
    await runAnalysis(info);
  };

  const handleSample = async () => {
    setLoading(true);
    setError(null);
    try {
      const sample = await createSampleDataset(apiClient);
      setFileInfo(sample);
      await runAnalysis(sample);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '示例数据处理失败');
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[100dvh] pt-28 pb-16 px-6">
      <div className="mx-auto max-w-2xl">
        {/* Hero section */}
        <div className="text-center mb-12 animate-fade-in-up">
          <div className="flex items-center justify-center gap-2 mb-5">
            <span className="tag tag-accent">
              <Sparkles className="w-3 h-3" />
              {BRAND_NAME} · 规则引擎
            </span>
          </div>
          <h1 className="font-display text-4xl md:text-5xl text-primary mb-4 leading-[1.1] tracking-tight font-semibold" style={{ textWrap: 'balance' }}>
            数据<span className="text-accent">洞察</span>，即刻呈现
          </h1>
          <p className="font-body text-sm text-secondary max-w-lg mx-auto leading-relaxed">
            上传 CSV / Excel，{BRAND_TAGLINE}自动生成可视化图表。<br />
            规则引擎提供深度解读与可执行行动计划
          </p>
        </div>

        {/* Upload area */}
        <div className="animate-fade-in-up stagger-1">
          <FileDrop />
        </div>

        {error && (
          <div className="mt-6 flex items-center gap-2.5 px-4 py-3 rounded-lg bg-error-subtle border border-error/25 animate-fade-in">
            <AlertCircle className="w-4 h-4 text-error flex-shrink-0" />
            <span className="font-body text-xs text-error">{error}</span>
          </div>
        )}

        {/* Generate button */}
        {fileInfo && (
          <div className="mt-6 text-center animate-fade-in-up stagger-2">
            <button
              onClick={() => handleGenerate(fileInfo.file_id)}
              disabled={loading}
              className="btn-primary text-sm px-10 py-3.5"
            >
              {loading ? (
                <>
                  <div className="w-4 h-4 rounded-full border-2 border-canvas/30 border-t-canvas animate-spin" />
                  分析生成中…
                </>
              ) : (
                <>
                  <Activity className="w-4 h-4" />
                  开始洞察分析
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </div>
        )}

        {/* Sample data */}
        <div className="mt-10 text-center animate-fade-in-up stagger-3">
          <div className="flex items-center justify-center gap-3 mb-4">
            <div className="h-px flex-1 max-w-[80px] bg-subtle" />
            <span className="font-body text-xs text-tertiary">或者</span>
            <div className="h-px flex-1 max-w-[80px] bg-subtle" />
          </div>
          <button
            onClick={handleSample}
            disabled={loading}
            className="btn-secondary text-sm"
          >
            <Database className="w-4 h-4 text-accent" />
            加载示例数据快速体验
          </button>
        </div>

        <AnalysisHistoryPanel />
      </div>
    </div>
  );
}
