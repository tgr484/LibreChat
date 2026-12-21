/**
 * Runtime shapes of the DocValidator REST API (docs/docvalidator-librechat-integration.md §5).
 * Field names mirror the service's snake_case JSON.
 */

export interface DocvalidatorRuntimeConfig {
  /** Service root, e.g. `http://docvalidator:8000` (no trailing slash). */
  baseURL: string;
  /** Service Bearer for `Authorization`; the user rides in `X-LibreChat-User`. */
  serviceToken: string;
  /** DocHub MCP (`/agents`) — private per-user chat uploads. */
  dochubMCP?: { url: string; serviceToken: string };
  requestTimeoutMs: number;
}

/** Result of DocHub's `upload_document` MCP tool (its JSON lives in `content[0].text`). */
export interface DochubUploadResult {
  document_id: number;
  status: string;
  collection_id: number;
  url: string;
  filename: string;
  deduplicated?: boolean;
}

export type DocvalidatorConversionStatus = 'pending' | 'converting' | 'done' | 'error';

export interface DocvalidatorDocument {
  id: number;
  owner_id: number;
  original_filename: string;
  file_type: string;
  conversion_status: DocvalidatorConversionStatus | string;
  conversion_error?: string | null;
  page_count?: number | null;
  page_unit?: string | null;
  source?: string;
  uploaded_at?: string;
}

export interface DocvalidatorProfileRole {
  key: string;
  label?: string;
  required?: boolean;
}

export interface DocvalidatorProfile {
  id: number;
  key: string;
  name: string;
  description?: string | null;
  group_id?: number;
  roles: DocvalidatorProfileRole[];
  criteria_count?: number;
}

export interface DocvalidatorCriterion {
  id: number;
  title: string;
  description?: string | null;
  section?: string | null;
  position?: number;
}

export interface DocvalidatorCriteriaGroup {
  id: number;
  name?: string;
  criteria: DocvalidatorCriterion[];
}

export interface DocvalidatorRunDocument {
  role_key: string;
  document_id: number;
  original_filename?: string;
}

export interface DocvalidatorRunResult {
  criterion_id: number;
  criterion_title?: string;
  criterion_description?: string | null;
  doc_role?: string | null;
  page_reference?: string | null;
  status: string;
  evidence_quote?: string | null;
  defect_quote?: string | null;
  recommendation?: string | null;
  judge_status?: string | null;
  judge_comment?: string | null;
}

export interface DocvalidatorRun {
  /** REST answers with `id`, not `run_id` (§5) — the view must not guess. */
  id: number;
  status: string;
  profile_name?: string | null;
  results?: DocvalidatorRunResult[];
  documents?: DocvalidatorRunDocument[];
}

export interface DocvalidatorRunCreatePayload {
  profile_key: string;
  documents: Array<{ document_id: number; role_key?: string | null }>;
  llm_mode?: string;
  llm_model?: string | null;
  llm_judge?: string | null;
}

export interface DocvalidatorPreviewRole {
  key: string;
  label: string;
  confidence: number;
}

export interface DocvalidatorPreviewDocument {
  document_id: number;
  filename: string;
  conversion_status: string;
  roles: DocvalidatorPreviewRole[];
}

export interface DocvalidatorPackagePreview {
  profile_key: string;
  required: Array<{ key: string; label: string }>;
  documents: DocvalidatorPreviewDocument[];
  auto_coverage: { covered: string[]; missing: string[] };
}

export interface DocvalidatorPackagePreviewPayload {
  profile_key: string;
  document_ids: number[];
}

export interface DocvalidatorAskTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface DocvalidatorAskPayload {
  question: string;
  history: DocvalidatorAskTurn[];
}

export interface DocvalidatorAskAnswer {
  run_id: number;
  answer: string;
}

/**
 * Режим «Исправление ошибок» (correction runs). SQLite отдаёт `verified` числом
 * (0/1), а `categories` — JSON-строкой; имена полей остаются snake_case.
 */
export interface DocvalidatorCorrectionItem {
  id: number;
  run_id: number;
  document_id: number;
  unit_no: number;
  category: string;
  before: string;
  after: string;
  comment?: string | null;
  verified: number;
  state: string;
}

export interface DocvalidatorCorrectionRunDocument {
  document_id: number;
  status: string;
  units_total: number;
  units_done: number;
  logic_status: string;
  error?: string | null;
  original_filename?: string;
  file_type?: string;
  page_unit?: string | null;
  page_count?: number | null;
}

export interface DocvalidatorCorrectionRun {
  id: number;
  status: string;
  categories?: string | null;
  llm_mode?: string | null;
  llm_model?: string | null;
  started_by?: number;
  created_at?: string;
  documents?: DocvalidatorCorrectionRunDocument[];
  items?: DocvalidatorCorrectionItem[];
}

export interface DocvalidatorCorrectionCreatePayload {
  document_ids: number[];
  categories?: string[] | null;
  llm_mode?: string;
  llm_model?: string | null;
}

export interface DocvalidatorCorrectionReport {
  run_id: number;
  status: string;
  report_markdown: string;
}

/** Raw file passthrough for the export route (never parsed as JSON). */
export interface DocvalidatorCorrectionExportResult {
  body: Buffer;
  contentType: string;
  disposition?: string;
  /** `X-Corrections-Skipped`: fixes whose text was not found in the original. */
  skipped?: number;
}
