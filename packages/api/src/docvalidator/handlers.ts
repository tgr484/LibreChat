import { logger } from '@librechat/data-schemas';
import { mergeFileConfig } from 'librechat-data-provider';
import type { Response } from 'express';
import type {
  DocvalidatorAskPayload,
  DocvalidatorAskTurn,
  DocvalidatorCorrectionCreatePayload,
  DocvalidatorPackagePreviewPayload,
  DocvalidatorRunCreatePayload,
} from './types';
import type { DocvalidatorResourceKind } from './ownership';
import type { DocvalidatorClient } from './client';
import type { ServerRequest } from '~/types';
import { claimDocvalidatorResources, ownsDocvalidatorResources } from './ownership';
import { createDocvalidatorClient, DocvalidatorError } from './client';
import { assertUploadContentAllowed } from '~/files/preflight';
import { resolveDocvalidatorConfig } from './config';
import { sendUploadPolicyError } from '~/files/sse';

type Failure = { ok: false; status: number; message: string };
type Opened = { ok: true; client: DocvalidatorClient; ldapId: string };

const isResourceId = (id: number): boolean => Number.isSafeInteger(id) && id > 0;

/**
 * busboy (used by multer) decodes the multipart filename as latin1, so a
 * UTF-8 Cyrillic name arrives mojibake ("Ð¤Ð°Ð¹Ð»_Ð§Ð¥..."). Reinterpret the
 * bytes as UTF-8; the latin1 round-trip check converts only genuine
 * latin1-of-UTF8 mojibake, never an already correctly decoded name.
 */
function decodeUploadFilename(name: string): string {
  if (!name || !/[^\x00-\x7F]/.test(name)) {
    return name;
  }
  const fixed = Buffer.from(name, 'latin1').toString('utf8');
  if (fixed.includes('\uFFFD')) {
    return name;
  }
  return Buffer.from(fixed, 'utf8').toString('latin1') === name ? fixed : name;
}

/** Mirrors the service's ask limits, so a bad payload fails here rather than as a 502. */
const ASK_TEXT_LIMIT = 4000;
const ASK_HISTORY_LIMIT = 12;

/**
 * A client acting as the requesting user. The identity comes from the session
 * only, so a model can never validate documents belonging to someone else.
 * The same normalization as the DocHub upload path (`trim().toLowerCase()`)
 * keeps one principal across both services.
 */
function openDocvalidator(req: ServerRequest): Opened | Failure {
  const config = resolveDocvalidatorConfig(req.config?.docvalidator);
  if (!config) {
    return { ok: false, status: 503, message: 'DocValidator integration is not configured' };
  }
  const ldapId = typeof req.user?.ldapId === 'string' ? req.user.ldapId.trim().toLowerCase() : '';
  if (!ldapId) {
    return {
      ok: false,
      status: 403,
      message: 'DocValidator is available only to users signed in with LDAP',
    };
  }
  return { ok: true, client: createDocvalidatorClient({ config, ldapId }), ldapId };
}

/**
 * The proxy runs under a shared service Bearer, so it must not forward ids the
 * local ownership ledger does not tie to this user. Ledger errors fail closed.
 */
async function assertOwned(
  ldapId: string,
  kind: DocvalidatorResourceKind,
  ids: number[],
): Promise<Failure | undefined> {
  try {
    if (await ownsDocvalidatorResources(ldapId, kind, ids)) {
      return undefined;
    }
  } catch (error) {
    logger.error(`[docvalidator] ownership ledger unavailable for ${kind} access`, error);
    return { ok: false, status: 503, message: 'DocValidator ownership store is unavailable' };
  }
  return { ok: false, status: 404, message: 'Not found' };
}

async function claim(
  ldapId: string,
  kind: DocvalidatorResourceKind,
  ids: number[],
): Promise<Failure | undefined> {
  try {
    await claimDocvalidatorResources(ldapId, kind, ids);
    return undefined;
  } catch (error) {
    logger.error(`[docvalidator] could not claim ${kind} ownership`, error);
    return { ok: false, status: 502, message: 'DocValidator ownership store is unavailable' };
  }
}

/**
 * The service's `detail` is written for humans (and in the user's language), so
 * it is passed through; anything unexpected collapses to a generic 502.
 */
function failureFrom(error: unknown, context: string): Failure {
  if (error instanceof DocvalidatorError) {
    logger.warn(`[docvalidator] ${context}: ${error.message}`);
    if (error.status === 404 || error.status === 429) {
      return { ok: false, status: error.status, message: error.message };
    }
    if (error.status != null && error.status >= 400 && error.status < 500) {
      return { ok: false, status: 400, message: error.message };
    }
    return { ok: false, status: 502, message: 'DocValidator is not available' };
  }
  logger.error(`[docvalidator] ${context} failed`, error);
  return { ok: false, status: 502, message: 'DocValidator is not available' };
}

async function run<T>(
  req: ServerRequest,
  context: string,
  handler: (client: ReturnType<typeof createDocvalidatorClient>) => Promise<T>,
): Promise<T | Failure> {
  const opened = openDocvalidator(req);
  if (!opened.ok) {
    return opened;
  }
  try {
    return await handler(opened.client);
  } catch (error) {
    return failureFrom(error, context);
  }
}

const sendFailure = (res: Response, failure: Failure): Response =>
  res.status(failure.status).json({ error: failure.message });

/** `GET /api/docvalidator/profiles` — the profile picker of the validation view. */
export async function listDocvalidatorProfilesHandler(
  req: ServerRequest,
  res: Response,
): Promise<Response> {
  const result = await run(req, 'profiles', (client) => client.listProfiles());
  if ((result as Failure).ok === false) {
    return sendFailure(res, result as Failure);
  }
  return res.status(200).json(result);
}

/**
 * `POST /api/docvalidator/documents` — multer (memory) must have filled
 * `req.file`; the bytes are forwarded to the service as multipart.
 */
export async function uploadDocvalidatorDocumentHandler(
  req: ServerRequest & { file?: { buffer: Buffer; originalname: string; mimetype: string } },
  res: Response,
): Promise<Response> {
  const file = req.file;
  if (!file?.buffer?.length) {
    return res.status(400).json({ error: 'No file was uploaded' });
  }
  const opened = openDocvalidator(req);
  if (!opened.ok) {
    return sendFailure(res, opened);
  }
  const filename = decodeUploadFilename(file.originalname);
  try {
    await assertUploadContentAllowed({
      filters: req.config?.filters,
      file: { originalname: filename, mimetype: file.mimetype, size: file.buffer.length },
      fileConfig: mergeFileConfig(req.config?.fileConfig),
      rawFileMode: 'opaque',
      ocrConfigured: false,
      ragConfigured: false,
    });
    const result = await opened.client.uploadDocument({
      bytes: file.buffer,
      filename,
      mimetype: file.mimetype,
    });
    if (!isResourceId(result?.id)) {
      throw new DocvalidatorError('Upload response is missing a valid document ID');
    }
    const claimed = await claim(opened.ldapId, 'document', [result.id]);
    if (claimed) {
      return sendFailure(res, claimed);
    }
    return res.status(201).json(result);
  } catch (error) {
    if (sendUploadPolicyError(res, null, error)) {
      return res;
    }
    return sendFailure(res, failureFrom(error, 'upload'));
  }
}

/** `GET /api/docvalidator/documents/:id` — conversion status for the view. */
export async function getDocvalidatorDocumentHandler(
  req: ServerRequest & { params: { id?: string } },
  res: Response,
): Promise<Response> {
  const documentId = Number(req.params.id);
  if (!isResourceId(documentId)) {
    return res.status(400).json({ error: 'Bad document id' });
  }
  const opened = openDocvalidator(req);
  if (!opened.ok) {
    return sendFailure(res, opened);
  }
  const denied = await assertOwned(opened.ldapId, 'document', [documentId]);
  if (denied) {
    return sendFailure(res, denied);
  }
  try {
    return res.status(200).json(await opened.client.getDocument(documentId));
  } catch (error) {
    return sendFailure(res, failureFrom(error, `document ${documentId}`));
  }
}

/** `GET /api/docvalidator/criteria-groups/:id` — the criteria of a profile's group. */
export async function getDocvalidatorCriteriaHandler(
  req: ServerRequest & { params: { id?: string } },
  res: Response,
): Promise<Response> {
  const groupId = Number(req.params.id);
  if (!isResourceId(groupId)) {
    return res.status(400).json({ error: 'Bad group id' });
  }
  const result = await run(req, `criteria ${groupId}`, (client) =>
    client.getCriteriaGroup(groupId),
  );
  if ((result as Failure).ok === false) {
    return sendFailure(res, result as Failure);
  }
  return res.status(200).json(result);
}

/** `POST /api/docvalidator/validation-runs` — start a validation. */
export async function createDocvalidatorRunHandler(
  req: ServerRequest & { body?: DocvalidatorRunCreatePayload },
  res: Response,
): Promise<Response> {
  const payload = req.body;
  if (
    typeof payload?.profile_key !== 'string' ||
    !payload.profile_key.trim() ||
    !Array.isArray(payload.documents) ||
    payload.documents.length === 0 ||
    !payload.documents.every(
      (doc) =>
        doc &&
        isResourceId(doc.document_id) &&
        (doc.role_key == null || typeof doc.role_key === 'string'),
    )
  ) {
    return res
      .status(400)
      .json({ error: 'profile_key and valid document IDs and roles are required' });
  }
  const documents = payload.documents.map(({ document_id, role_key }) => ({
    document_id,
    role_key,
  }));
  const opened = openDocvalidator(req);
  if (!opened.ok) {
    return sendFailure(res, opened);
  }
  const denied = await assertOwned(
    opened.ldapId,
    'document',
    documents.map((doc) => doc.document_id),
  );
  if (denied) {
    return sendFailure(res, denied);
  }
  try {
    const result = await opened.client.createRun({
      profile_key: payload.profile_key,
      documents,
      llm_mode: payload.llm_mode,
      llm_model: payload.llm_model,
      llm_judge: payload.llm_judge,
    });
    if (!isResourceId(result?.id)) {
      throw new DocvalidatorError('Run response is missing a valid run ID');
    }
    const claimed = await claim(opened.ldapId, 'run', [result.id]);
    if (claimed) {
      return sendFailure(res, claimed);
    }
    return res.status(201).json(result);
  } catch (error) {
    return sendFailure(res, failureFrom(error, 'create run'));
  }
}

/** `POST /api/docvalidator/validation-runs/package-preview` — auto roles and coverage. */
export async function previewDocvalidatorPackageHandler(
  req: ServerRequest & { body?: DocvalidatorPackagePreviewPayload },
  res: Response,
): Promise<Response> {
  const payload = req.body;
  const validIds =
    Array.isArray(payload?.document_ids) &&
    payload.document_ids.length > 0 &&
    payload.document_ids.every(isResourceId);
  if (typeof payload?.profile_key !== 'string' || payload.profile_key.trim() === '' || !validIds) {
    return res.status(400).json({
      error: 'profile_key and a non-empty document_ids array of positive integers are required',
    });
  }
  const opened = openDocvalidator(req);
  if (!opened.ok) {
    return sendFailure(res, opened);
  }
  const denied = await assertOwned(opened.ldapId, 'document', payload.document_ids);
  if (denied) {
    return sendFailure(res, denied);
  }
  try {
    return res.status(200).json(
      await opened.client.packagePreview({
        profile_key: payload.profile_key,
        document_ids: payload.document_ids,
      }),
    );
  } catch (error) {
    return sendFailure(res, failureFrom(error, 'package preview'));
  }
}

/** `GET /api/docvalidator/validation-runs/:id` — polling the run result. */
export async function getDocvalidatorRunHandler(
  req: ServerRequest & { params: { id?: string } },
  res: Response,
): Promise<Response> {
  const runId = Number(req.params.id);
  if (!isResourceId(runId)) {
    return res.status(400).json({ error: 'Bad run id' });
  }
  const opened = openDocvalidator(req);
  if (!opened.ok) {
    return sendFailure(res, opened);
  }
  const denied = await assertOwned(opened.ldapId, 'run', [runId]);
  if (denied) {
    return sendFailure(res, denied);
  }
  try {
    return res.status(200).json(await opened.client.getRun(runId));
  } catch (error) {
    return sendFailure(res, failureFrom(error, `run ${runId}`));
  }
}

/** `POST /api/docvalidator/validation-runs/:id/cancel` — stop a running validation. */
export async function cancelDocvalidatorRunHandler(
  req: ServerRequest & { params: { id?: string } },
  res: Response,
): Promise<Response> {
  const runId = Number(req.params.id);
  if (!isResourceId(runId)) {
    return res.status(400).json({ error: 'Bad run id' });
  }
  const opened = openDocvalidator(req);
  if (!opened.ok) {
    return sendFailure(res, opened);
  }
  const denied = await assertOwned(opened.ldapId, 'run', [runId]);
  if (denied) {
    return sendFailure(res, denied);
  }
  try {
    return res.status(200).json(await opened.client.cancelRun(runId));
  } catch (error) {
    return sendFailure(res, failureFrom(error, 'cancel run'));
  }
}

type AskValidation = { ok: false; error: string } | { ok: true; payload: DocvalidatorAskPayload };

/**
 * Normalizes the ask body: a missing `history` is an empty conversation, every
 * turn must be a known role with a bounded string, and the question itself is
 * required. Returns the payload ready to forward, or the reason to reject it.
 */
function validateAskPayload(body: unknown): AskValidation {
  const source = body as Partial<DocvalidatorAskPayload> | undefined;
  const question = source?.question;
  if (typeof question !== 'string' || question.trim() === '' || question.length > ASK_TEXT_LIMIT) {
    return {
      ok: false,
      error: `question must be a non-empty string of at most ${ASK_TEXT_LIMIT} characters`,
    };
  }
  const history = source?.history ?? [];
  if (!Array.isArray(history) || history.length > ASK_HISTORY_LIMIT) {
    return { ok: false, error: `history must be an array of at most ${ASK_HISTORY_LIMIT} turns` };
  }
  for (const turn of history) {
    const candidate = turn as Partial<DocvalidatorAskTurn> | undefined;
    if (candidate?.role !== 'user' && candidate?.role !== 'assistant') {
      return { ok: false, error: "each history turn must have role 'user' or 'assistant'" };
    }
    if (typeof candidate.content !== 'string' || candidate.content.length > ASK_TEXT_LIMIT) {
      return {
        ok: false,
        error: `each history turn content must be a string of at most ${ASK_TEXT_LIMIT} characters`,
      };
    }
  }
  return { ok: true, payload: { question, history } };
}

/** `POST /api/docvalidator/validation-runs/:id/ask` — a question about the run's package. */
export async function askDocvalidatorRunHandler(
  req: ServerRequest & { params: { id?: string }; body?: DocvalidatorAskPayload },
  res: Response,
): Promise<Response> {
  const runId = Number(req.params.id);
  if (!isResourceId(runId)) {
    return res.status(400).json({ error: 'Bad run id' });
  }
  const validated = validateAskPayload(req.body);
  if (!validated.ok) {
    return res.status(400).json({ error: validated.error });
  }
  const opened = openDocvalidator(req);
  if (!opened.ok) {
    return sendFailure(res, opened);
  }
  const denied = await assertOwned(opened.ldapId, 'run', [runId]);
  if (denied) {
    return sendFailure(res, denied);
  }
  try {
    return res.status(200).json(await opened.client.askRun(runId, validated.payload));
  } catch (error) {
    return sendFailure(res, failureFrom(error, 'ask run'));
  }
}

/** `POST /api/docvalidator/correction-runs` — start a correction run. */
export async function createDocvalidatorCorrectionRunHandler(
  req: ServerRequest & { body?: DocvalidatorCorrectionCreatePayload },
  res: Response,
): Promise<Response> {
  const payload = req.body;
  const validIds =
    Array.isArray(payload?.document_ids) &&
    payload.document_ids.length > 0 &&
    payload.document_ids.every(isResourceId);
  if (!validIds) {
    return res
      .status(400)
      .json({ error: 'a non-empty document_ids array of positive integers is required' });
  }
  const opened = openDocvalidator(req);
  if (!opened.ok) {
    return sendFailure(res, opened);
  }
  const denied = await assertOwned(opened.ldapId, 'document', payload.document_ids);
  if (denied) {
    return sendFailure(res, denied);
  }
  try {
    const result = await opened.client.createCorrectionRun({
      document_ids: payload.document_ids,
      categories: payload.categories ?? null,
      llm_mode: payload.llm_mode,
      llm_model: payload.llm_model,
    });
    if (!isResourceId(result?.id)) {
      throw new DocvalidatorError('Correction run response is missing a valid run ID');
    }
    const claimed = await claim(opened.ldapId, 'correction', [result.id]);
    if (claimed) {
      return sendFailure(res, claimed);
    }
    return res.status(202).json(result);
  } catch (error) {
    return sendFailure(res, failureFrom(error, 'create correction run'));
  }
}

/** `GET /api/docvalidator/correction-runs/:id` — poll a correction run (docs + items). */
export async function getDocvalidatorCorrectionRunHandler(
  req: ServerRequest & { params: { id?: string } },
  res: Response,
): Promise<Response> {
  const runId = Number(req.params.id);
  if (!isResourceId(runId)) {
    return res.status(400).json({ error: 'Bad run id' });
  }
  const opened = openDocvalidator(req);
  if (!opened.ok) {
    return sendFailure(res, opened);
  }
  const denied = await assertOwned(opened.ldapId, 'correction', [runId]);
  if (denied) {
    return sendFailure(res, denied);
  }
  try {
    return res.status(200).json(await opened.client.getCorrectionRun(runId));
  } catch (error) {
    return sendFailure(res, failureFrom(error, `correction run ${runId}`));
  }
}

/** `POST /api/docvalidator/correction-runs/:id/cancel` — stop a live correction run. */
export async function cancelDocvalidatorCorrectionRunHandler(
  req: ServerRequest & { params: { id?: string } },
  res: Response,
): Promise<Response> {
  const runId = Number(req.params.id);
  if (!isResourceId(runId)) {
    return res.status(400).json({ error: 'Bad run id' });
  }
  const opened = openDocvalidator(req);
  if (!opened.ok) {
    return sendFailure(res, opened);
  }
  const denied = await assertOwned(opened.ldapId, 'correction', [runId]);
  if (denied) {
    return sendFailure(res, denied);
  }
  try {
    return res.status(200).json(await opened.client.cancelCorrectionRun(runId));
  } catch (error) {
    return sendFailure(res, failureFrom(error, 'cancel correction run'));
  }
}

/** `GET /api/docvalidator/correction-runs/:id/report` — the markdown summary. */
export async function getDocvalidatorCorrectionReportHandler(
  req: ServerRequest & { params: { id?: string } },
  res: Response,
): Promise<Response> {
  const runId = Number(req.params.id);
  if (!isResourceId(runId)) {
    return res.status(400).json({ error: 'Bad run id' });
  }
  const opened = openDocvalidator(req);
  if (!opened.ok) {
    return sendFailure(res, opened);
  }
  const denied = await assertOwned(opened.ldapId, 'correction', [runId]);
  if (denied) {
    return sendFailure(res, denied);
  }
  try {
    return res.status(200).json(await opened.client.getCorrectionReport(runId));
  } catch (error) {
    return sendFailure(res, failureFrom(error, 'correction report'));
  }
}

/**
 * `GET /api/docvalidator/correction-runs/:id/documents/:docId/export` — the fixed
 * Markdown attachment. The bytes and the Content-Disposition are forwarded as-is;
 * the body is never parsed as JSON.
 */
export async function exportDocvalidatorCorrectionDocumentHandler(
  req: ServerRequest & { params: { id?: string; docId?: string } },
  res: Response,
): Promise<Response> {
  const runId = Number(req.params.id);
  const documentId = Number(req.params.docId);
  if (!isResourceId(runId) || !isResourceId(documentId)) {
    return res.status(400).json({ error: 'Bad run or document id' });
  }
  const opened = openDocvalidator(req);
  if (!opened.ok) {
    return sendFailure(res, opened);
  }
  const denied = await assertOwned(opened.ldapId, 'correction', [runId]);
  if (denied) {
    return sendFailure(res, denied);
  }
  try {
    const file = await opened.client.exportCorrectionDocument(runId, documentId);
    res.setHeader('Content-Type', file.contentType);
    if (file.disposition) {
      res.setHeader('Content-Disposition', file.disposition);
    }
    if (file.skipped != null) {
      res.setHeader('X-Corrections-Skipped', String(file.skipped));
    }
    return res.status(200).end(file.body);
  } catch (error) {
    return sendFailure(res, failureFrom(error, 'correction export'));
  }
}

/**
 * `PATCH /api/docvalidator/correction-items/:id` — accept/reject one suggestion.
 * No local ledger: an item has no run prefix in its URL, and the service already
 * scopes it by `X-LibreChat-User` (a foreign item answers 404), so the identity
 * forwarded here is the authoritative gate.
 */
export async function patchDocvalidatorCorrectionItemHandler(
  req: ServerRequest & {
    params: { id?: string };
    body?: { state?: 'accepted' | 'rejected' };
  },
  res: Response,
): Promise<Response> {
  const itemId = Number(req.params.id);
  if (!isResourceId(itemId)) {
    return res.status(400).json({ error: 'Bad item id' });
  }
  const state = req.body?.state;
  if (state !== 'accepted' && state !== 'rejected') {
    return res.status(400).json({ error: "state must be 'accepted' or 'rejected'" });
  }
  const opened = openDocvalidator(req);
  if (!opened.ok) {
    return sendFailure(res, opened);
  }
  try {
    return res.status(200).json(await opened.client.patchCorrectionItem(itemId, { state }));
  } catch (error) {
    return sendFailure(res, failureFrom(error, 'patch correction item'));
  }
}
