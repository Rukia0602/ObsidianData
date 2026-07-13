import { describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiError } from './apiClient';

describe('ApiClient', () => {
  it('preserves the browser receiver when using the default fetch implementation', async () => {
    const receiverAwareFetch = vi.fn(async function (this: typeof globalThis) {
      if (this !== globalThis) {
        throw new TypeError('Illegal invocation');
      }
      return Response.json({ success: true });
    }) as typeof fetch;
    vi.stubGlobal('fetch', receiverAwareFetch);

    try {
      const client = new ApiClient({ getToken: async () => 'session-token' });

      await expect(client.request('/api/health')).resolves.toMatchObject({ success: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('adds the Clerk bearer token and parses JSON responses', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer session-token');
      expect(new Headers(init?.headers).get('Accept')).toBe('application/json');
      return Response.json({ success: true, value: 42 });
    }) as typeof fetch;
    const client = new ApiClient({ getToken: async () => 'session-token', fetcher });

    await expect(client.request<{ value: number }>('/api/value')).resolves.toMatchObject({ value: 42 });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('surfaces structured API errors with their status and code', async () => {
    const fetcher = vi.fn(async () => Response.json(
      { success: false, code: 'DATASET_NOT_FOUND', error: '数据集不存在' },
      { status: 404 },
    )) as typeof fetch;
    const client = new ApiClient({ getToken: async () => 'session-token', fetcher });

    await expect(client.request('/api/datasets/missing')).rejects.toMatchObject({
      name: 'ApiError',
      status: 404,
      code: 'DATASET_NOT_FOUND',
      message: '数据集不存在',
    });
  });

  it('rejects successful non-JSON responses instead of masking them', async () => {
    const fetcher = vi.fn(async () => new Response('<html>proxy error</html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    })) as typeof fetch;
    const client = new ApiClient({ getToken: async () => 'session-token', fetcher });

    await expect(client.request('/api/value')).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
      status: 200,
    });
  });

  it('fails before fetching when no session token is available', async () => {
    const fetcher = vi.fn() as unknown as typeof fetch;
    const client = new ApiClient({ getToken: async () => null, fetcher });

    await expect(client.request('/api/value')).rejects.toBeInstanceOf(ApiError);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
