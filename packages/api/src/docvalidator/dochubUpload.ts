import axios from 'axios';
import { logger } from '@librechat/data-schemas';

import type { AxiosInstance } from 'axios';
import type { DochubUploadResult, DocvalidatorRuntimeConfig } from './types';
import { DocvalidatorError } from './client';

export interface DochubUploadParams {
  runtime: DocvalidatorRuntimeConfig;
  /** LDAP login — the future DocHub owner of the document. */
  ldapId: string;
  bytes: Buffer;
  filename: string;
  title?: string;
  /** Test seam. */
  http?: AxiosInstance;
}

interface RpcContentItem {
  type?: string;
  text?: string;
}

interface RpcResponse {
  result?: { content?: RpcContentItem[]; isError?: boolean };
  error?: { code?: number; message?: string };
}

/**
 * Uploads a chat attachment into DocHub through its MCP endpoint, acting as the
 * requesting user (service Bearer + `X-LibreChat-User`). DocHub stores the file
 * privately in the user's auto-collection and recognizes it itself, so the
 * document can later reach DocValidator as `import_document(dochub_doc_id)`.
 *
 * The endpoint is a hand-rolled stateless MCP server: plain JSON-RPC POSTs, no
 * session id unless one is handed back.
 */
/** DocHub's own save limit; base64 inflates bytes by ~4/3, hence the JSON body cap. */
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_JSON_BODY_BYTES = 80 * 1024 * 1024;

export async function uploadToDochubViaMCP({
  runtime,
  ldapId,
  bytes,
  filename,
  title,
  http,
}: DochubUploadParams): Promise<DochubUploadResult> {
  const dochub = runtime.dochubMCP;
  if (!dochub) {
    throw new DocvalidatorError(
      'DocHub MCP upload is not configured — set docvalidator.dochubMCPURL/dochubServiceToken',
    );
  }
  if (bytes.length > MAX_UPLOAD_BYTES) {
    throw new DocvalidatorError(
      `File is larger than the ${Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))} MB DocHub limit`,
    );
  }

  const client =
    http ??
    axios.create({
      baseURL: dochub.url,
      timeout: runtime.requestTimeoutMs,
      maxBodyLength: MAX_JSON_BODY_BYTES,
      maxContentLength: MAX_JSON_BODY_BYTES,
      validateStatus: () => true,
      headers: {
        Authorization: `Bearer ${dochub.serviceToken}`,
        'X-LibreChat-User': ldapId,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
    });

  let sessionId: string | undefined;
  async function rpc(payload: Record<string, unknown>, isNotification = false): Promise<RpcResponse> {
    const response = await client.post('/', payload, {
      headers: sessionId ? { 'mcp-session-id': sessionId } : undefined,
    });
    sessionId = (response.headers?.['mcp-session-id'] as string | undefined) ?? sessionId;
    if (response.status === 401) {
      throw new DocvalidatorError('DocHub MCP rejected the service token (401)');
    }
    if (response.status >= 400 && !isNotification) {
      const detail = typeof response.data?.error?.message === 'string'
        ? response.data.error.message
        : `HTTP ${response.status}`;
      throw new DocvalidatorError(`DocHub MCP: ${detail}`);
    }
    return (response.data ?? {}) as RpcResponse;
  }

  const startedAt = Date.now();
  try {
    const init = await rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'librechat', version: '1.0' },
      },
    });
    if (init.error) {
      throw new DocvalidatorError(`DocHub MCP initialize failed: ${init.error.message ?? 'unknown'}`);
    }
    await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, true);

    const call = await rpc({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'upload_document',
        arguments: {
          filename,
          content_base64: bytes.toString('base64'),
          ...(title ? { title } : {}),
        },
      },
    });
    if (call.error) {
      throw new DocvalidatorError(`DocHub upload failed: ${call.error.message ?? 'unknown'}`);
    }
    const text = call.result?.content?.find((item) => item.type === 'text' || item.text)?.text;
    if (call.result?.isError || !text) {
      throw new DocvalidatorError(`DocHub upload failed: ${text ?? 'empty response'}`);
    }
    const parsed = JSON.parse(text) as DochubUploadResult;
    if (!Number.isInteger(parsed.document_id) || parsed.document_id <= 0) {
      throw new DocvalidatorError(`DocHub upload returned no document id: ${text.slice(0, 200)}`);
    }
    logger.info(
      `[docvalidator] ldap=${ldapId} dochub_upload doc=${parsed.document_id} status=${parsed.status} ms=${Date.now() - startedAt}`,
    );
    return parsed;
  } catch (error) {
    if (error instanceof DocvalidatorError) {
      throw error;
    }
    logger.warn(
      `[docvalidator] ldap=${ldapId} dochub_upload transport=${(error as Error).message}`,
    );
    throw new DocvalidatorError('DocHub is unreachable');
  }
}
