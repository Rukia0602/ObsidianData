export type GetToken = () => Promise<string | null>;

export interface ApiErrorPayload {
  success?: false;
  code?: string;
  error?: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(message: string, status: number, code: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ApiClientOptions {
  getToken: GetToken;
  fetcher?: typeof fetch;
}

export class ApiClient {
  private readonly getToken: GetToken;
  private readonly fetcher: typeof fetch;

  constructor({ getToken, fetcher }: ApiClientOptions) {
    this.getToken = getToken;
    this.fetcher = fetcher ?? ((input, init) => globalThis.fetch(input, init));
  }

  async getAuthorizationHeaders(): Promise<Record<string, string>> {
    const token = await this.getToken();
    if (!token) {
      throw new ApiError('登录状态已失效，请重新登录', 401, 'AUTH_REQUIRED');
    }
    return { Authorization: `Bearer ${token}` };
  }

  async request<T>(path: string, init: RequestInit = {}, authenticated = true): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    if (authenticated) {
      const authHeaders = await this.getAuthorizationHeaders();
      headers.set('Authorization', authHeaders.Authorization);
    }
    if (typeof init.body === 'string' && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    let response: Response;
    try {
      response = await this.fetcher(path, { ...init, headers });
    } catch (error) {
      throw new ApiError(
        error instanceof Error ? error.message : '网络请求失败',
        0,
        'NETWORK_ERROR',
        error,
      );
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    const isJson = contentType.includes('application/json') || contentType.includes('+json');
    let payload: unknown;
    try {
      payload = isJson ? await response.json() : await response.text();
    } catch (error) {
      throw new ApiError('服务端返回了无效 JSON', response.status, 'INVALID_RESPONSE', error);
    }

    if (!response.ok) {
      const apiError = isJson && payload && typeof payload === 'object'
        ? payload as ApiErrorPayload
        : undefined;
      throw new ApiError(
        apiError?.error || (typeof payload === 'string' && payload.trim()) || `请求失败 (${response.status})`,
        response.status,
        apiError?.code || 'HTTP_ERROR',
        payload,
      );
    }

    if (!isJson) {
      throw new ApiError('服务端返回了非 JSON 响应', response.status, 'INVALID_RESPONSE', payload);
    }
    return payload as T;
  }
}
