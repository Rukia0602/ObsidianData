import { createClerkClient } from '@clerk/backend';
import { neon } from '@neondatabase/serverless';
import { del } from '@vercel/blob';
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { defineHandler } from 'nitro/h3';

const MAX_UPLOAD_SIZE = 10 * 1024 * 1024;
const CLIENT_TOKEN_TTL_MS = 15 * 60 * 1000;
const ALLOWED_CONTENT_TYPES = [
  'text/csv',
  'application/csv',
  'application/octet-stream',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface UploadPayload {
  datasetId: string;
}

interface UploadTokenPayload extends UploadPayload {
  ownerId: string;
}

interface PendingDataset {
  id: string;
  blob_pathname: string;
}

class FunctionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function json(payload: unknown, status = 200) {
  return Response.json(payload, { status });
}

type EnvironmentName =
  | 'BLOB_READ_WRITE_TOKEN'
  | 'CLERK_AUTHORIZED_PARTIES'
  | 'CLERK_SECRET_KEY'
  | 'DATABASE_URL'
  | 'VITE_CLERK_PUBLISHABLE_KEY';

function requireEnvironment(name: EnvironmentName) {
  const value = process.env[name];
  if (!value) throw new FunctionError(500, 'CONFIGURATION_ERROR', `缺少服务端环境变量 ${name}`);
  return value;
}

function authorizedParties() {
  const configured = requireEnvironment('CLERK_AUTHORIZED_PARTIES').split(',');
  const deploymentHost = process.env.VERCEL_URL?.trim();
  const values = deploymentHost ? [...configured, `https://${deploymentHost}`] : configured;
  const normalized = values.map((value) => {
    const candidate = value.trim();
    if (!candidate) return null;

    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      throw new FunctionError(500, 'CONFIGURATION_ERROR', 'CLERK_AUTHORIZED_PARTIES must contain valid origins');
    }
    const isOrigin = ['http:', 'https:'].includes(url.protocol)
      && !url.username
      && !url.password
      && url.pathname === '/'
      && !url.search
      && !url.hash;
    if (!isOrigin || candidate.includes('*')) {
      throw new FunctionError(500, 'CONFIGURATION_ERROR', 'CLERK_AUTHORIZED_PARTIES 必须是精确 origin');
    }
    return url.origin;
  }).filter((value): value is string => value !== null);
  const parties = [...new Set(normalized)];
  if (!parties.length) {
    throw new FunctionError(500, 'CONFIGURATION_ERROR', 'CLERK_AUTHORIZED_PARTIES must not be empty');
  }
  return parties;
}

function parseClientPayload(value: string | null): UploadPayload {
  if (!value) throw new FunctionError(400, 'INVALID_UPLOAD_PAYLOAD', '缺少上传数据集标识');
  let payload: Partial<UploadPayload>;
  try {
    payload = JSON.parse(value) as Partial<UploadPayload>;
  } catch {
    throw new FunctionError(400, 'INVALID_UPLOAD_PAYLOAD', '上传数据集标识不是有效 JSON');
  }
  if (typeof payload.datasetId !== 'string' || !payload.datasetId) {
    throw new FunctionError(400, 'INVALID_UPLOAD_PAYLOAD', '上传数据集标识无效');
  }
  if (!UUID_PATTERN.test(payload.datasetId)) {
    throw new FunctionError(400, 'INVALID_UPLOAD_PAYLOAD', 'Dataset ID must be a UUID');
  }
  return { datasetId: payload.datasetId };
}

function parseTokenPayload(value: string | null | undefined): UploadTokenPayload {
  if (!value) throw new FunctionError(400, 'INVALID_UPLOAD_TOKEN', 'Blob upload token payload is missing');
  let payload: Partial<UploadTokenPayload>;
  try {
    payload = JSON.parse(value) as Partial<UploadTokenPayload>;
  } catch {
    throw new FunctionError(400, 'INVALID_UPLOAD_TOKEN', 'Blob upload token payload is invalid');
  }
  if (typeof payload.ownerId !== 'string' || !payload.ownerId) {
    throw new FunctionError(400, 'INVALID_UPLOAD_TOKEN', 'Blob upload token owner is invalid');
  }
  if (typeof payload.datasetId !== 'string' || !UUID_PATTERN.test(payload.datasetId)) {
    throw new FunctionError(400, 'INVALID_UPLOAD_TOKEN', 'Blob upload token dataset is invalid');
  }
  return { datasetId: payload.datasetId, ownerId: payload.ownerId };
}

async function authenticate(request: Request) {
  const clerk = createClerkClient({
    secretKey: requireEnvironment('CLERK_SECRET_KEY'),
    publishableKey: requireEnvironment('VITE_CLERK_PUBLISHABLE_KEY'),
  });
  const state = await clerk.authenticateRequest(request, { authorizedParties: authorizedParties() });
  if (!state.isAuthenticated) return null;
  return state.toAuth().userId;
}

async function findPendingDataset(datasetId: string, ownerId: string) {
  try {
    const sql = neon(requireEnvironment('DATABASE_URL'));
    const rows = await sql`
      SELECT datasets.id, datasets.blob_pathname
      FROM datasets
      JOIN owner_states ON owner_states.owner_id = datasets.owner_id
      WHERE datasets.id = ${datasetId}::uuid
        AND datasets.owner_id = ${ownerId}
        AND datasets.status = 'uploading'
        AND owner_states.deleted_at IS NULL
      LIMIT 1
    `;
    return (rows[0] as PendingDataset | undefined) ?? null;
  } catch (error) {
    if (error instanceof FunctionError) throw error;
    console.error('Pending dataset lookup failed', error);
    throw new FunctionError(503, 'DATABASE_ERROR', '无法校验待上传数据集');
  }
}

async function datasetOwnsBlob(datasetId: string, ownerId: string, pathname: string) {
  try {
    const sql = neon(requireEnvironment('DATABASE_URL'));
    const rows = await sql`
      SELECT datasets.id
      FROM datasets
      JOIN owner_states ON owner_states.owner_id = datasets.owner_id
      WHERE datasets.id = ${datasetId}::uuid
        AND datasets.owner_id = ${ownerId}
        AND datasets.blob_pathname = ${pathname}
        AND datasets.status <> 'deleting'
        AND owner_states.deleted_at IS NULL
      LIMIT 1
    `;
    return rows.length > 0;
  } catch (error) {
    if (error instanceof FunctionError) throw error;
    console.error('Completed upload ownership lookup failed', error);
    throw new FunctionError(503, 'DATABASE_ERROR', 'Unable to verify completed Blob ownership');
  }
}

async function deleteOrphanedBlob(url: string) {
  try {
    await del(url, { token: requireEnvironment('BLOB_READ_WRITE_TOKEN') });
  } catch (error) {
    console.error('Orphaned Blob cleanup failed', error);
    throw new FunctionError(503, 'BLOB_CLEANUP_ERROR', 'Unable to clean up an orphaned Blob');
  }
}

export async function handleBlobUpload(request: Request) {
  if (request.method !== 'POST') {
    return json({ success: false, code: 'METHOD_NOT_ALLOWED', error: '仅支持 POST 请求' }, 405);
  }

  try {
    const body = await request.clone().json() as HandleUploadBody;
    let ownerId: string | null = null;

    if (body.type === 'blob.generate-client-token') {
      ownerId = await authenticate(request);
      if (!ownerId) {
        return json({ success: false, code: 'UNAUTHORIZED', error: '登录状态无效' }, 401);
      }
    }

    const response = await handleUpload({
      request,
      body,
      token: requireEnvironment('BLOB_READ_WRITE_TOKEN'),
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        if (!ownerId) throw new FunctionError(401, 'UNAUTHORIZED', '上传授权上下文缺失');
        const { datasetId } = parseClientPayload(clientPayload);
        const dataset = await findPendingDataset(datasetId, ownerId);
        if (!dataset || dataset.blob_pathname !== pathname) {
          throw new FunctionError(404, 'UPLOAD_NOT_FOUND', '待上传数据集不存在或 Blob 路径不匹配');
        }

        return {
          allowedContentTypes: ALLOWED_CONTENT_TYPES,
          maximumSizeInBytes: MAX_UPLOAD_SIZE,
          validUntil: Date.now() + CLIENT_TOKEN_TTL_MS,
          addRandomSuffix: false,
          allowOverwrite: false,
          tokenPayload: JSON.stringify({ datasetId, ownerId }),
        };
      },
      onUploadCompleted: async ({ blob, tokenPayload }) => {
        const { datasetId, ownerId } = parseTokenPayload(tokenPayload);
        if (await datasetOwnsBlob(datasetId, ownerId, blob.pathname)) return;
        await deleteOrphanedBlob(blob.url);
      },
    });

    return json(response);
  } catch (error) {
    console.error('Blob upload authorization failed', error);
    const message = error instanceof Error ? error.message : 'Blob 上传授权失败';
    const status = error instanceof FunctionError ? error.status : 400;
    const code = error instanceof FunctionError ? error.code : 'BLOB_UPLOAD_ERROR';
    return json({ success: false, code, error: message }, status);
  }
}

export default defineHandler((event) => handleBlobUpload(event.req));
