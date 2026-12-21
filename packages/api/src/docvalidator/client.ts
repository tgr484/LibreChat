import axios from 'axios';
import { logger } from '@librechat/data-schemas';

import type { AxiosInstance } from 'axios';
import type {
  DocvalidatorAskAnswer,
  DocvalidatorAskPayload,
  DocvalidatorCorrectionCreatePayload,
  DocvalidatorCorrectionExportResult,
  DocvalidatorCorrectionItem,
  DocvalidatorCorrectionReport,
  DocvalidatorCorrectionRun,
  DocvalidatorCriteriaGroup,
  DocvalidatorDocument,
  DocvalidatorPackagePreview,
  DocvalidatorPackagePreviewPayload,
  DocvalidatorProfile,
  DocvalidatorRun,
  DocvalidatorRunCreatePayload,
  DocvalidatorRuntimeConfig,
} from './types';

/** Carries the service's status and `detail` so routes can map them to the client. */
export class DocvalidatorError extends Error {
  status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'DocvalidatorError';
    this.status = status;
  }
}

export interface DocvalidatorClient {
  listProfiles(): Promise<{ profiles: DocvalidatorProfile[] }>;
  uploadDocument(params: {
    bytes: Buffer;
    filename: string;
    mimetype?: string;
  }): Promise<DocvalidatorDocument>;
  getDocument(documentId: number): Promise<DocvalidatorDocument>;
  getCriteriaGroup(groupId: number): Promise<DocvalidatorCriteriaGroup>;
  createRun(payload: DocvalidatorRunCreatePayload): Promise<DocvalidatorRun>;
  getRun(runId: number): Promise<DocvalidatorRun>;
  cancelRun(runId: number): Promise<DocvalidatorRun>;
  askRun(runId: number, payload: DocvalidatorAskPayload): Promise<DocvalidatorAskAnswer>;
  packagePreview(payload: DocvalidatorPackagePreviewPayload): Promise<DocvalidatorPackagePreview>;
  createCorrectionRun(
    payload: DocvalidatorCorrectionCreatePayload,
  ): Promise<DocvalidatorCorrectionRun>;
  getCorrectionRun(runId: number): Promise<DocvalidatorCorrectionRun>;
  cancelCorrectionRun(runId: number): Promise<DocvalidatorCorrectionRun>;
  getCorrectionReport(runId: number): Promise<DocvalidatorCorrectionReport>;
  patchCorrectionItem(
    itemId: number,
    payload: { state: 'accepted' | 'rejected' },
  ): Promise<DocvalidatorCorrectionItem>;
  exportCorrectionDocument(
    runId: number,
    documentId: number,
  ): Promise<DocvalidatorCorrectionExportResult>;
}

export interface DocvalidatorClientParams {
  config: DocvalidatorRuntimeConfig;
  /** LDAP login — the document owner on the DocValidator side (§ per-user identity). */
  ldapId: string;
  /** Test seam. */
  http?: AxiosInstance;
}

/** FastAPI answers errors as `{ detail }`; keep it short and never echo tokens. */
function detailOf(data: unknown): string {
  if (typeof data === 'string') {
    return data.slice(0, 300);
  }
  const detail = (data as { detail?: unknown } | undefined)?.detail;
  if (typeof detail === 'string') {
    return detail.slice(0, 300);
  }
  return detail == null ? '' : JSON.stringify(detail).slice(0, 300);
}

/** Ask runs an LLM over the package and can be slow, so it outlives the instance timeout. */
const ASK_TIMEOUT_MS = 180_000;

export function createDocvalidatorClient(params: DocvalidatorClientParams): DocvalidatorClient {
  const { config, ldapId } = params;
  const http =
    params.http ??
    axios.create({
      baseURL: config.baseURL,
      timeout: config.requestTimeoutMs,
      maxRedirects: 0,
      validateStatus: () => true,
      headers: {
        Authorization: `Bearer ${config.serviceToken}`,
        'X-LibreChat-User': ldapId,
      },
    });

  async function request<TResponse>(options: {
    route: string;
    url: string;
    method: 'get' | 'post' | 'patch';
    data?: unknown;
    headers?: Record<string, string>;
    /** Overrides the instance timeout for this call only (undefined keeps the default). */
    timeoutMs?: number;
  }): Promise<TResponse> {
    const startedAt = Date.now();
    let status: number;
    let payload: unknown;
    try {
      const response = await http.request({
        url: options.url,
        method: options.method,
        data: options.data,
        headers: options.headers,
        timeout: options.timeoutMs,
      });
      status = response.status;
      payload = response.data;
    } catch (error) {
      logger.warn(
        `[docvalidator] ldap=${ldapId} route=${options.route} transport=${(error as Error).message}`,
      );
      throw new DocvalidatorError('DocValidator is unreachable');
    }

    logger.info(
      `[docvalidator] ldap=${ldapId} route=${options.route} status=${status} ms=${Date.now() - startedAt}`,
    );
    if (status >= 200 && status < 300) {
      return payload as TResponse;
    }
    const detail = detailOf(payload);
    throw new DocvalidatorError(
      detail ? `DocValidator ${status}: ${detail}` : `DocValidator ${status}`,
      status,
    );
  }

  return {
    listProfiles: () =>
      request<{ profiles: DocvalidatorProfile[] }>({
        route: '/api/profiles',
        url: '/api/profiles',
        method: 'get',
      }),

    uploadDocument: ({ bytes, filename, mimetype }) => {
      const form = new FormData();
      // Copy into a plain ArrayBuffer-backed view: BlobPart rejects Buffer's
      // ArrayBufferLike (SharedArrayBuffer has no `resize`).
      const view = new Uint8Array(bytes.byteLength);
      view.set(bytes);
      form.append(
        'file',
        new Blob([view], { type: mimetype ?? 'application/octet-stream' }),
        filename,
      );
      return request<DocvalidatorDocument>({
        route: '/api/documents',
        url: '/api/documents',
        method: 'post',
        data: form,
        // axios must not pre-set JSON content-type over the multipart boundary.
        headers: { 'content-type': 'multipart/form-data' },
      });
    },

    getDocument: (documentId) =>
      request<DocvalidatorDocument>({
        route: '/api/documents/{id}',
        url: `/api/documents/${documentId}`,
        method: 'get',
      }),

    getCriteriaGroup: (groupId) =>
      request<DocvalidatorCriteriaGroup>({
        route: '/api/criteria-groups/{id}',
        url: `/api/criteria-groups/${groupId}`,
        method: 'get',
      }),

    createRun: (payload) =>
      request<DocvalidatorRun>({
        route: '/api/validation-runs',
        url: '/api/validation-runs',
        method: 'post',
        data: payload,
      }),

    getRun: (runId) =>
      request<DocvalidatorRun>({
        route: '/api/validation-runs/{id}',
        url: `/api/validation-runs/${runId}`,
        method: 'get',
      }),

    cancelRun: (runId) =>
      request<DocvalidatorRun>({
        route: '/api/validation-runs/{id}/cancel',
        url: `/api/validation-runs/${runId}/cancel`,
        method: 'post',
      }),

    askRun: (runId, payload) =>
      request<DocvalidatorAskAnswer>({
        route: '/api/validation-runs/{id}/ask',
        url: `/api/validation-runs/${runId}/ask`,
        method: 'post',
        data: payload,
        timeoutMs: ASK_TIMEOUT_MS,
      }),

    packagePreview: (payload) =>
      request<DocvalidatorPackagePreview>({
        route: '/api/validation-runs/package-preview',
        url: '/api/validation-runs/package-preview',
        method: 'post',
        data: payload,
      }),

    createCorrectionRun: (payload) =>
      request<DocvalidatorCorrectionRun>({
        route: '/api/correction-runs',
        url: '/api/correction-runs',
        method: 'post',
        data: payload,
      }),

    getCorrectionRun: (runId) =>
      request<DocvalidatorCorrectionRun>({
        route: '/api/correction-runs/{id}',
        url: `/api/correction-runs/${runId}`,
        method: 'get',
      }),

    cancelCorrectionRun: (runId) =>
      request<DocvalidatorCorrectionRun>({
        route: '/api/correction-runs/{id}/cancel',
        url: `/api/correction-runs/${runId}/cancel`,
        method: 'post',
      }),

    getCorrectionReport: (runId) =>
      request<DocvalidatorCorrectionReport>({
        route: '/api/correction-runs/{id}/report',
        url: `/api/correction-runs/${runId}/report`,
        method: 'get',
      }),

    patchCorrectionItem: (itemId, payload) =>
      request<DocvalidatorCorrectionItem>({
        route: '/api/correction-items/{id}',
        url: `/api/correction-items/${itemId}`,
        method: 'patch',
        data: payload,
      }),

    /**
     * The export is a file attachment (text/markdown + Content-Disposition), so it
     * must bypass the JSON helper: fetch the bytes as-is and forward the headers.
     * A non-2xx body is FastAPI's JSON `{ detail }` — decode it for the error.
     */
    exportCorrectionDocument: async (runId, documentId) => {
      const route = '/api/correction-runs/{id}/documents/{docId}/export';
      const url = `/api/correction-runs/${runId}/documents/${documentId}/export`;
      const startedAt = Date.now();
      let response;
      try {
        response = await http.request({ url, method: 'get', responseType: 'arraybuffer' });
      } catch (error) {
        logger.warn(
          `[docvalidator] ldap=${ldapId} route=${route} transport=${(error as Error).message}`,
        );
        throw new DocvalidatorError('DocValidator is unreachable');
      }
      logger.info(
        `[docvalidator] ldap=${ldapId} route=${route} status=${response.status} ms=${Date.now() - startedAt}`,
      );
      const headers = (response.headers ?? {}) as Record<string, unknown>;
      if (response.status >= 200 && response.status < 300) {
        const skipped =
          headers['x-corrections-skipped'] != null
            ? Number(headers['x-corrections-skipped'])
            : undefined;
        return {
          body: Buffer.from(response.data),
          contentType: String(headers['content-type'] ?? 'text/markdown; charset=utf-8'),
          disposition:
            headers['content-disposition'] != null
              ? String(headers['content-disposition'])
              : undefined,
          skipped: skipped != null && Number.isFinite(skipped) ? skipped : undefined,
        };
      }
      let detailPayload: unknown;
      try {
        detailPayload = JSON.parse(Buffer.from(response.data).toString('utf8'));
      } catch {
        detailPayload = undefined;
      }
      const detail = detailOf(detailPayload);
      throw new DocvalidatorError(
        detail ? `DocValidator ${response.status}: ${detail}` : `DocValidator ${response.status}`,
        response.status,
      );
    },
  };
}
