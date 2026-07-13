import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  del: vi.fn(),
  handleUpload: vi.fn(),
  neon: vi.fn(),
}));

vi.mock('@clerk/backend', () => ({
  createClerkClient: () => ({ authenticateRequest: mocks.authenticateRequest }),
}));

vi.mock('@neondatabase/serverless', () => ({ neon: mocks.neon }));
vi.mock('@vercel/blob', () => ({ del: mocks.del }));
vi.mock('@vercel/blob/client', () => ({ handleUpload: mocks.handleUpload }));

import { handleBlobUpload } from '../../server/api/blob-upload';

const DATASET_ID = '123e4567-e89b-42d3-a456-426614174000';
const PATHNAME = `datasets/user-a/${DATASET_ID}.csv`;

interface UploadOptions {
  onBeforeGenerateToken: (
    pathname: string,
    clientPayload: string | null,
  ) => Promise<Record<string, unknown>>;
  onUploadCompleted: (body: {
    blob: { pathname: string; url: string };
    tokenPayload?: string | null;
  }) => Promise<void>;
}

function uploadRequest(datasetId: string) {
  return new Request('https://example.test/api/blob-upload', {
    method: 'POST',
    headers: {
      authorization: 'Bearer valid-token',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ type: 'blob.generate-client-token', datasetId }),
  });
}

describe('blob upload function', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'blob-token');
    vi.stubEnv('CLERK_AUTHORIZED_PARTIES', 'https://example.test');
    vi.stubEnv('CLERK_SECRET_KEY', 'clerk-secret');
    vi.stubEnv('DATABASE_URL', 'postgresql://database.test/db');
    vi.stubEnv('VITE_CLERK_PUBLISHABLE_KEY', 'pk_test_value');
    vi.stubEnv('VERCEL_URL', '');

    mocks.authenticateRequest.mockResolvedValue({
      isAuthenticated: true,
      toAuth: () => ({ userId: 'user-a' }),
    });
    mocks.del.mockResolvedValue(undefined);
  });

  it('authorizes the pending owner and returns the complete upload policy', async () => {
    let sqlText = '';
    const query = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      sqlText = strings.join('?');
      return [{ id: values[0], blob_pathname: PATHNAME }];
    });
    mocks.neon.mockReturnValue(query);

    let policy: Record<string, unknown> | undefined;
    mocks.handleUpload.mockImplementation(async ({ onBeforeGenerateToken }: UploadOptions) => {
      policy = await onBeforeGenerateToken(PATHNAME, JSON.stringify({ datasetId: DATASET_ID }));
      return { type: 'blob.generate-client-token', clientToken: 'client-token' };
    });

    const response = await handleBlobUpload(uploadRequest(DATASET_ID));

    expect(response.status).toBe(200);
    expect(mocks.authenticateRequest).toHaveBeenCalledWith(
      expect.any(Request),
      { authorizedParties: ['https://example.test'] },
    );
    expect(query).toHaveBeenCalledOnce();
    expect(sqlText).toContain('JOIN owner_states');
    expect(sqlText).toContain('owner_states.deleted_at IS NULL');
    expect(sqlText).toContain('datasets.owner_id =');
    expect(policy).toMatchObject({
      maximumSizeInBytes: 10 * 1024 * 1024,
      addRandomSuffix: false,
      allowOverwrite: false,
    });
    expect(policy?.validUntil).toEqual(expect.any(Number));
    expect(policy?.validUntil as number).toBeGreaterThan(Date.now());
    expect(policy?.validUntil as number).toBeLessThanOrEqual(Date.now() + 15 * 60 * 1000);
    expect(policy?.allowedContentTypes).toEqual(expect.arrayContaining([
      'text/csv',
      'application/csv',
      'application/octet-stream',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ]));
  });

  it('adds the current Vercel deployment to the exact authorized parties', async () => {
    vi.stubEnv('CLERK_AUTHORIZED_PARTIES', 'https://stable.example.test');
    vi.stubEnv('VERCEL_URL', 'current.example.test');
    mocks.authenticateRequest.mockResolvedValue({ isAuthenticated: false });

    const response = await handleBlobUpload(uploadRequest(DATASET_ID));

    expect(response.status).toBe(401);
    expect(mocks.authenticateRequest).toHaveBeenCalledWith(
      expect.any(Request),
      { authorizedParties: ['https://stable.example.test', 'https://current.example.test'] },
    );
  });

  it.each([',', 'https://*.example.test', 'not-an-origin'])(
    'fails closed for an invalid authorized party list: %s',
    async (configured) => {
      vi.stubEnv('CLERK_AUTHORIZED_PARTIES', configured);

      const response = await handleBlobUpload(uploadRequest(DATASET_ID));

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toMatchObject({
        success: false,
        code: 'CONFIGURATION_ERROR',
      });
      expect(mocks.authenticateRequest).not.toHaveBeenCalled();
      expect(mocks.handleUpload).not.toHaveBeenCalled();
    },
  );

  it('rejects unauthenticated token requests before invoking the Blob SDK', async () => {
    mocks.authenticateRequest.mockResolvedValue({ isAuthenticated: false });

    const response = await handleBlobUpload(uploadRequest(DATASET_ID));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      code: 'UNAUTHORIZED',
    });
    expect(mocks.handleUpload).not.toHaveBeenCalled();
  });

  it('rejects an invalid dataset UUID before querying Neon', async () => {
    mocks.handleUpload.mockImplementation(async ({ onBeforeGenerateToken }: UploadOptions) => {
      await onBeforeGenerateToken(PATHNAME, JSON.stringify({ datasetId: 'not-a-uuid' }));
      return {};
    });

    const response = await handleBlobUpload(uploadRequest('not-a-uuid'));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      code: 'INVALID_UPLOAD_PAYLOAD',
    });
    expect(mocks.neon).not.toHaveBeenCalled();
  });

  it('deletes a completed Blob when its dataset or owner no longer exists', async () => {
    const blob = { pathname: PATHNAME, url: 'https://blob.example.test/private.csv' };
    let sqlText = '';
    const query = vi.fn(async (strings: TemplateStringsArray) => {
      sqlText = strings.join('?');
      return [];
    });
    mocks.neon.mockReturnValue(query);
    mocks.handleUpload.mockImplementation(async ({ onUploadCompleted }: UploadOptions) => {
      await onUploadCompleted({
        blob,
        tokenPayload: JSON.stringify({ datasetId: DATASET_ID, ownerId: 'user-a' }),
      });
      return { type: 'blob.upload-completed', response: 'ok' };
    });
    const request = new Request('https://example.test/api/blob-upload', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'blob.upload-completed', payload: { blob } }),
    });

    const response = await handleBlobUpload(request);

    expect(response.status).toBe(200);
    expect(query).toHaveBeenCalledOnce();
    expect(sqlText).toContain("datasets.status <> 'deleting'");
    expect(sqlText).toContain('datasets.blob_pathname =');
    expect(sqlText).toContain('owner_states.deleted_at IS NULL');
    expect(mocks.del).toHaveBeenCalledWith(blob.url, { token: 'blob-token' });
    expect(mocks.authenticateRequest).not.toHaveBeenCalled();
  });

  it('keeps a completed Blob while its dataset and owner still exist', async () => {
    const blob = { pathname: PATHNAME, url: 'https://blob.example.test/private.csv' };
    mocks.neon.mockReturnValue(vi.fn(async () => [{ id: DATASET_ID }]));
    mocks.handleUpload.mockImplementation(async ({ onUploadCompleted }: UploadOptions) => {
      await onUploadCompleted({
        blob,
        tokenPayload: JSON.stringify({ datasetId: DATASET_ID, ownerId: 'user-a' }),
      });
      return { type: 'blob.upload-completed', response: 'ok' };
    });
    const request = new Request('https://example.test/api/blob-upload', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'blob.upload-completed', payload: { blob } }),
    });

    const response = await handleBlobUpload(request);

    expect(response.status).toBe(200);
    expect(mocks.del).not.toHaveBeenCalled();
  });

  it('returns 503 when an orphaned Blob cannot be deleted', async () => {
    const blob = { pathname: PATHNAME, url: 'https://blob.example.test/private.csv' };
    mocks.neon.mockReturnValue(vi.fn(async () => []));
    mocks.del.mockRejectedValueOnce(new Error('Blob unavailable'));
    mocks.handleUpload.mockImplementation(async ({ onUploadCompleted }: UploadOptions) => {
      await onUploadCompleted({
        blob,
        tokenPayload: JSON.stringify({ datasetId: DATASET_ID, ownerId: 'user-a' }),
      });
      return { type: 'blob.upload-completed', response: 'ok' };
    });
    const request = new Request('https://example.test/api/blob-upload', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'blob.upload-completed', payload: { blob } }),
    });

    const response = await handleBlobUpload(request);

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      code: 'BLOB_CLEANUP_ERROR',
    });
  });
});
