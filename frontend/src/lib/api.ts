import { upload } from '@vercel/blob/client';
import type {
  ActionPlan,
  AiAnalysis,
  ColumnTypes,
  Dataset,
  FileInfo,
  Insights,
  RawDataRow,
} from '@/store/useAppStore';
import { ApiClient, ApiError } from '@/lib/apiClient';

export const MAX_UPLOAD_SIZE_BYTES = 10 * 1024 * 1024;
const ALLOWED_FILE_EXTENSIONS = ['.csv', '.xlsx', '.xls'];

export interface ApiResponse {
  success: boolean;
  code?: string;
  error?: string;
}

export type UploadResponse = ApiResponse & FileInfo;

export type CreateUploadResponse = ApiResponse & {
  dataset_id: string;
  pathname: string;
};

export type ProcessResponse = ApiResponse & {
  file_info?: FileInfo;
  insights?: Insights;
  analysis?: AiAnalysis;
  actions?: ActionPlan[];
};

export type SampleResponse = ApiResponse & FileInfo;

export type DatasetListResponse = ApiResponse & { datasets: Dataset[] };

export type DatasetDetailResponse = ApiResponse & {
  file_info: FileInfo;
  insights?: Insights;
  analysis?: AiAnalysis;
  actions?: ActionPlan[];
  layout?: DashboardLayout | null;
};

export type RawDataResponse = ApiResponse & {
  columns?: string[];
  column_types?: ColumnTypes;
  row_count?: number;
  offset?: number;
  limit?: number;
  has_more?: boolean;
  sort_col?: string;
  sort_dir?: string;
  data?: RawDataRow[];
};

export type FilterMetaColumn = {
  type: 'category' | 'numeric' | 'text';
  values?: string[];
  min?: number;
  max?: number;
};

export type FilterMetaResponse = ApiResponse & {
  column_types?: ColumnTypes;
  filter_meta?: Record<string, FilterMetaColumn>;
};

export type FilterDataResponse = ApiResponse & {
  row_count?: number;
  offset?: number;
  limit?: number;
  has_more?: boolean;
  sort_col?: string;
  sort_dir?: string;
  data?: RawDataRow[];
};

export interface ChartSeriesPayload {
  ready: boolean;
  reason?: string;
  x?: string[];
  series?: { name: string; data: number[] }[];
  pie_data?: { name: string; value: number }[];
  points?: [number, number][];
  x_name?: string;
  y_name?: string;
  bins?: number[];
  labels?: string[];
  corr_data?: [number, number, number][];
  box_data?: number[][];
}

export type ChartSeriesResponse = ApiResponse & {
  series?: ChartSeriesPayload;
  filtered_row_count?: number;
};

export type PivotResponse = ApiResponse & {
  columns?: string[];
  row_count?: number;
  truncated?: boolean;
  data?: RawDataRow[];
};

export type CalculateResponse = PivotResponse & { column_types?: ColumnTypes };
export type ActionsResponse = ApiResponse & { actions?: ActionPlan[] };
export type StepUpdateResponse = ApiResponse & { action: ActionPlan };

export interface DashboardLayout {
  schema_version: number;
  revision: number;
  charts: unknown[];
}

export type LayoutResponse = ApiResponse & { layout: DashboardLayout | null };

export interface CompareDatasetsInput {
  dataset_ids: string[];
  category_col: string;
  value_col: string;
  aggregation: 'sum' | 'mean' | 'count' | 'min' | 'max';
}

export type CompareDatasetsResponse = ApiResponse & {
  categories: string[];
  series: { name: string; data: number[] }[];
};

function jsonBody(body: unknown): RequestInit {
  return { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } };
}

function encodeQuery(values?: Record<string, string | number | undefined>) {
  const params = new URLSearchParams();
  Object.entries(values ?? {}).forEach(([key, value]) => {
    if (value !== undefined) params.set(key, String(value));
  });
  const query = params.toString();
  return query ? `?${query}` : '';
}

function validateUpload(file: File) {
  const lowerName = file.name.toLowerCase();
  if (!ALLOWED_FILE_EXTENSIONS.some((extension) => lowerName.endsWith(extension))) {
    throw new ApiError('仅支持 CSV、XLSX、XLS 文件', 422, 'UNSUPPORTED_FILE_TYPE');
  }
  if (file.size > MAX_UPLOAD_SIZE_BYTES) {
    throw new ApiError('文件大小不能超过 10MB', 413, 'FILE_TOO_LARGE');
  }
}

export async function createUpload(client: ApiClient, file: File) {
  validateUpload(file);
  return client.request<CreateUploadResponse>('/api/datasets/uploads', {
    method: 'POST',
    ...jsonBody({
      file_name: file.name,
      file_size: file.size,
      content_type: file.type || 'application/octet-stream',
    }),
  });
}

export async function finalizeUpload(client: ApiClient, datasetId: string, blob: { url: string; pathname: string }) {
  return client.request<UploadResponse>(
    `/api/datasets/${encodeURIComponent(datasetId)}/finalize`,
    { method: 'POST', ...jsonBody(blob) },
  );
}

export async function uploadFile(client: ApiClient, file: File) {
  const pending = await createUpload(client, file);
  const authHeaders = await client.getAuthorizationHeaders();
  const blob = await upload(pending.pathname, file, {
    access: 'private',
    handleUploadUrl: '/api/blob-upload',
    clientPayload: JSON.stringify({ datasetId: pending.dataset_id }),
    contentType: file.type || undefined,
    headers: authHeaders,
  });
  return finalizeUpload(client, pending.dataset_id, { url: blob.url, pathname: blob.pathname });
}

export async function createSampleDataset(client: ApiClient) {
  return client.request<SampleResponse>('/api/datasets/sample', { method: 'POST' });
}

export async function processData(client: ApiClient, datasetId: string) {
  return client.request<ProcessResponse>(
    `/api/datasets/${encodeURIComponent(datasetId)}/process`,
    { method: 'POST' },
  );
}

export async function listDatasets(client: ApiClient) {
  return client.request<DatasetListResponse>('/api/datasets');
}

export async function fetchDataset(client: ApiClient, datasetId: string) {
  return client.request<DatasetDetailResponse>(`/api/datasets/${encodeURIComponent(datasetId)}`);
}

export async function deleteDataset(client: ApiClient, datasetId: string) {
  return client.request<ApiResponse>(`/api/datasets/${encodeURIComponent(datasetId)}`, {
    method: 'DELETE',
  });
}

export async function fetchRawData(
  client: ApiClient,
  datasetId: string,
  options?: { offset?: number; limit?: number; sort_col?: string; sort_dir?: string },
) {
  const query = encodeQuery(options);
  return client.request<RawDataResponse>(
    `/api/datasets/${encodeURIComponent(datasetId)}/data${query}`,
  );
}

export async function fetchFilterMeta(client: ApiClient, datasetId: string) {
  return client.request<FilterMetaResponse>(
    `/api/datasets/${encodeURIComponent(datasetId)}/filter-meta`,
  );
}

export async function filterData(
  client: ApiClient,
  datasetId: string,
  body: {
    filters: Record<string, unknown>;
    offset?: number;
    limit?: number;
    sort_col?: string;
    sort_dir?: string;
  },
) {
  return client.request<FilterDataResponse>(
    `/api/datasets/${encodeURIComponent(datasetId)}/filter`,
    { method: 'POST', ...jsonBody(body) },
  );
}

export async function fetchChartSeries(client: ApiClient, datasetId: string, body: Record<string, unknown>) {
  return client.request<ChartSeriesResponse>(
    `/api/datasets/${encodeURIComponent(datasetId)}/chart-series`,
    { method: 'POST', ...jsonBody(body) },
  );
}

export async function pivotData(client: ApiClient, datasetId: string, config: Record<string, string>) {
  return client.request<PivotResponse>(
    `/api/datasets/${encodeURIComponent(datasetId)}/pivot`,
    { method: 'POST', ...jsonBody(config) },
  );
}

export async function calculateColumn(client: ApiClient, datasetId: string, config: { name: string; formula: string }) {
  return client.request<CalculateResponse>(
    `/api/datasets/${encodeURIComponent(datasetId)}/calculate`,
    { method: 'POST', ...jsonBody(config) },
  );
}

export async function fetchActions(client: ApiClient, datasetId: string) {
  return client.request<ActionsResponse>(
    `/api/datasets/${encodeURIComponent(datasetId)}/actions`,
  );
}

export async function updateActionStep(
  client: ApiClient,
  datasetId: string,
  actionId: string,
  stepIndex: number,
  completed: boolean,
  revision: number,
) {
  return client.request<StepUpdateResponse>(
    `/api/datasets/${encodeURIComponent(datasetId)}/actions/${encodeURIComponent(actionId)}/steps/${stepIndex}`,
    { method: 'PATCH', ...jsonBody({ completed, revision }) },
  );
}

export async function fetchLayout(client: ApiClient, datasetId: string) {
  return client.request<LayoutResponse>(
    `/api/datasets/${encodeURIComponent(datasetId)}/layout`,
  );
}

export async function saveLayout(client: ApiClient, datasetId: string, layout: DashboardLayout) {
  return client.request<LayoutResponse>(
    `/api/datasets/${encodeURIComponent(datasetId)}/layout`,
    { method: 'PUT', ...jsonBody(layout) },
  );
}

export async function compareDatasets(client: ApiClient, input: CompareDatasetsInput) {
  return client.request<CompareDatasetsResponse>('/api/datasets/compare', {
    method: 'POST',
    ...jsonBody(input),
  });
}

export async function healthCheck(client: ApiClient) {
  return client.request<ApiResponse>('/api/health', {}, false);
}
