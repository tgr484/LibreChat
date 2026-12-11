import { logger } from '@librechat/data-schemas';

import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import type {
  DocvalidatorAskPayload,
  DocvalidatorAskTurn,
  DocvalidatorPackagePreviewPayload,
  DocvalidatorRunCreatePayload,
} from './types';
import { createDocvalidatorClient, DocvalidatorError } from './client';
import { resolveDocvalidatorConfig } from './config';

import type { DocvalidatorClient } from './client';

type Failure = { ok: false; status: number; message: string };
type Opened = { ok: true; client: DocvalidatorClient };

/** Mirrors the service's ask limits, so a bad payload fails here rather than as a 502. */
const ASK_TEXT_LIMIT = 4000;
const ASK_HISTORY_LIMIT = 12;

/**
 * A client acting as the requesting user. The identity comes from the session
 * only, so a model can never validate documents belonging to someone else.
 */
function openDocvalidator(req: ServerRequest): Opened | Failure {
  const config = resolveDocvalidatorConfig(req.config?.docvalidator);
  if (!config) {
    return { ok: false, status: 503, message: 'DocValidator integration is not configured' };
  }
  const ldapId = typeof req.user?.ldapId === 'string' ? req.user.ldapId.trim() : '';
  if (!ldapId) {
    return { ok: false, status: 403, message: 'DocValidator is available only to users signed in with LDAP' };
  }
  return { ok: true, client: createDocvalidatorClient({ config, ldapId }) };
}

/**
 * The service's `detail` is written for humans (and in the user's language), so
 * it is passed through; anything unexpected collapses to a generic 502.
 */
function failureFrom(error: unknown, context: string): Failure {
  if (error instanceof DocvalidatorError) {
    logger.warn(`[docvalidator] ${context}: ${error.message}`);
    if (error.status === 404) {
      return { ok: false, status: 404, message: error.message };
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
  const result = await run(req, 'upload', (client) =>
    client.uploadDocument({
      bytes: file.buffer,
      filename: file.originalname,
      mimetype: file.mimetype,
    }),
  );
  if ((result as Failure).ok === false) {
    return sendFailure(res, result as Failure);
  }
  return res.status(201).json(result);
}

/** `GET /api/docvalidator/documents/:id` — conversion status for the view. */
export async function getDocvalidatorDocumentHandler(
  req: ServerRequest & { params: { id?: string } },
  res: Response,
): Promise<Response> {
  const documentId = Number(req.params.id);
  if (!Number.isInteger(documentId) || documentId <= 0) {
    return res.status(400).json({ error: 'Bad document id' });
  }
  const result = await run(req, `document ${documentId}`, (client) => client.getDocument(documentId));
  if ((result as Failure).ok === false) {
    return sendFailure(res, result as Failure);
  }
  return res.status(200).json(result);
}

/** `GET /api/docvalidator/criteria-groups/:id` — the criteria of a profile's group. */
export async function getDocvalidatorCriteriaHandler(
  req: ServerRequest & { params: { id?: string } },
  res: Response,
): Promise<Response> {
  const groupId = Number(req.params.id);
  if (!Number.isInteger(groupId) || groupId <= 0) {
    return res.status(400).json({ error: 'Bad group id' });
  }
  const result = await run(req, `criteria ${groupId}`, (client) => client.getCriteriaGroup(groupId));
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
  if (!payload?.profile_key || !Array.isArray(payload.documents) || payload.documents.length === 0) {
    return res.status(400).json({ error: 'profile_key and a non-empty documents array are required' });
  }
  const result = await run(req, 'create run', (client) => client.createRun(payload));
  if ((result as Failure).ok === false) {
    return sendFailure(res, result as Failure);
  }
  return res.status(201).json(result);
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
    payload.document_ids.every((id) => Number.isInteger(id) && id > 0);
  if (typeof payload?.profile_key !== 'string' || payload.profile_key.trim() === '' || !validIds) {
    return res
      .status(400)
      .json({ error: 'profile_key and a non-empty document_ids array of positive integers are required' });
  }
  const result = await run(req, 'package preview', (client) => client.packagePreview(payload));
  if ((result as Failure).ok === false) {
    return sendFailure(res, result as Failure);
  }
  return res.status(200).json(result);
}

/** `GET /api/docvalidator/validation-runs/:id` — polling the run result. */
export async function getDocvalidatorRunHandler(
  req: ServerRequest & { params: { id?: string } },
  res: Response,
): Promise<Response> {
  const runId = Number(req.params.id);
  if (!Number.isInteger(runId) || runId <= 0) {
    return res.status(400).json({ error: 'Bad run id' });
  }
  const result = await run(req, `run ${runId}`, (client) => client.getRun(runId));
  if ((result as Failure).ok === false) {
    return sendFailure(res, result as Failure);
  }
  return res.status(200).json(result);
}

/** `POST /api/docvalidator/validation-runs/:id/cancel` — stop a running validation. */
export async function cancelDocvalidatorRunHandler(
  req: ServerRequest & { params: { id?: string } },
  res: Response,
): Promise<Response> {
  const runId = Number(req.params.id);
  if (!Number.isInteger(runId) || runId <= 0) {
    return res.status(400).json({ error: 'Bad run id' });
  }
  const result = await run(req, 'cancel run', (client) => client.cancelRun(runId));
  if ((result as Failure).ok === false) {
    return sendFailure(res, result as Failure);
  }
  return res.status(200).json(result);
}

type AskValidation =
  | { ok: false; error: string }
  | { ok: true; payload: DocvalidatorAskPayload };

/**
 * Normalizes the ask body: a missing `history` is an empty conversation, every
 * turn must be a known role with a bounded string, and the question itself is
 * required. Returns the payload ready to forward, or the reason to reject it.
 */
function validateAskPayload(body: unknown): AskValidation {
  const source = body as Partial<DocvalidatorAskPayload> | undefined;
  const question = source?.question;
  if (typeof question !== 'string' || question.trim() === '' || question.length > ASK_TEXT_LIMIT) {
    return { ok: false, error: `question must be a non-empty string of at most ${ASK_TEXT_LIMIT} characters` };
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
      return { ok: false, error: `each history turn content must be a string of at most ${ASK_TEXT_LIMIT} characters` };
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
  if (!Number.isInteger(runId) || runId <= 0) {
    return res.status(400).json({ error: 'Bad run id' });
  }
  const validated = validateAskPayload(req.body);
  if (!validated.ok) {
    return res.status(400).json({ error: validated.error });
  }
  const result = await run(req, 'ask run', (client) => client.askRun(runId, validated.payload));
  if ((result as Failure).ok === false) {
    return sendFailure(res, result as Failure);
  }
  return res.status(200).json(result);
}
