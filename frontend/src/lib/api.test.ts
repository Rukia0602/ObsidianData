import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from './apiClient';

const { blobUpload } = vi.hoisted(() => ({ blobUpload: vi.fn() }));

vi.mock('@vercel/blob/client', () => ({ upload: blobUpload }));

import { uploadFile } from './api';

describe('uploadFile', () => {
  beforeEach(() => blobUpload.mockReset());

  it('initializes, uploads privately with auth, and finalizes the dataset', async () => {
    const calls: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      calls.push(path);
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer session-token');

      if (path === '/api/datasets/uploads') {
        expect(JSON.parse(String(init?.body))).toMatchObject({
          file_name: 'orders.csv',
          file_size: expect.any(Number),
          content_type: 'text/csv',
        });
        return Response.json({
          success: true,
          dataset_id: 'dataset-id',
          pathname: 'datasets/user/dataset-id.csv',
        }, { status: 201 });
      }

      expect(path).toBe('/api/datasets/dataset-id/finalize');
      expect(JSON.parse(String(init?.body))).toEqual({
        url: 'https://blob.example/dataset-id.csv',
        pathname: 'datasets/user/dataset-id.csv',
      });
      return Response.json({
        success: true,
        file_id: 'dataset-id',
        file_name: 'orders.csv',
        row_count: 1,
        col_count: 1,
        file_size: 12,
        columns: ['amount'],
        preview_rows: [['12']],
      });
    }) as typeof fetch;
    const client = new ApiClient({ getToken: async () => 'session-token', fetcher });
    blobUpload.mockResolvedValue({
      url: 'https://blob.example/dataset-id.csv',
      pathname: 'datasets/user/dataset-id.csv',
    });

    const file = new File(['amount\n12\n'], 'orders.csv', { type: 'text/csv' });
    await expect(uploadFile(client, file)).resolves.toMatchObject({ file_id: 'dataset-id' });

    expect(calls).toEqual(['/api/datasets/uploads', '/api/datasets/dataset-id/finalize']);
    expect(blobUpload).toHaveBeenCalledWith(
      'datasets/user/dataset-id.csv',
      file,
      expect.objectContaining({
        access: 'private',
        handleUploadUrl: '/api/blob-upload',
        headers: { Authorization: 'Bearer session-token' },
      }),
    );
  });
});
