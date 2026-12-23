/**
 * Client-side mirrors of the DocValidator REST responses the `/docvalidator`
 * view consumes (`api/server/routes/docvalidator.js`). Field names stay in the
 * service's snake_case so the view renders them without a translation layer.
 */

export type DvConversionStatus = 'pending' | 'converting' | 'done' | 'error' | string;

export interface DvDocument {
  id: number;
  owner_id: number;
  original_filename: string;
  file_type: string;
  conversion_status: DvConversionStatus;
  conversion_error?: string | null;
  /** Зеркало MDdoc-job'а во время распознавания (stages queued|parsing|recognizing|assembling). */
  conv_stage?: string | null;
  conv_pages_done?: number | null;
  conv_pages_total?: number | null;
  page_count?: number | null;
  page_unit?: string | null;
  source?: string;
  uploaded_at?: string;
}

export interface DvProfileRole {
  key: string;
  label?: string;
  required?: boolean;
}

export interface DvProfile {
  id: number;
  key: string;
  name: string;
  description?: string | null;
  group_id?: number;
  roles: DvProfileRole[];
  criteria_count?: number;
}

export interface DvCriterion {
  id: number;
  title: string;
  description?: string | null;
  section?: string | null;
  position?: number;
}

export interface DvCriteriaGroup {
  id: number;
  name?: string;
  criteria: DvCriterion[];
}

export interface DvRunResult {
  criterion_id: number;
  criterion_title?: string;
  status: string;
  criterion_description?: string | null;
  criterion_section?: string | null;
  doc_role?: string | null;
  page_reference?: string | null;
  evidence_quote?: string | null;
  defect_quote?: string | null;
  recommendation?: string | null;
  judge_status?: string | null;
  judge_comment?: string | null;
}

export interface DvRunDocument {
  role_key: string;
  document_id: number;
  original_filename?: string;
}

export interface DvRun {
  /** REST answers with `id`, not `run_id` — do not guess. */
  id: number;
  status: string;
  profile_name?: string | null;
  results?: DvRunResult[];
  documents?: DvRunDocument[];
}

export interface DvRunCreatePayload {
  profile_key: string;
  documents: Array<{ document_id: number; role_key?: string | null }>;
  llm_mode?: string;
  llm_model?: string | null;
  llm_judge?: string | null;
}

export interface DvAskTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface DvAskPayload {
  question: string;
  history: DvAskTurn[];
}

export interface DvAskAnswer {
  run_id: number;
  answer: string;
}

export interface DvPreviewRole {
  key: string;
  label: string;
  confidence: number;
}

export interface DvPreviewDocument {
  document_id: number;
  filename: string;
  conversion_status: string;
  conv_stage?: string | null;
  conv_pages_done?: number | null;
  conv_pages_total?: number | null;
  roles: DvPreviewRole[];
}

export interface DvPackagePreview {
  profile_key: string;
  required: Array<{ key: string; label: string }>;
  documents: DvPreviewDocument[];
  auto_coverage: { covered: string[]; missing: string[] };
}

/** Режим «Исправление ошибок»: SQLite отдаёт `verified` числом (0/1). */
export interface DvCorrectionItem {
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

export interface DvCorrectionRunDocument {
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

export interface DvCorrectionRunDetail {
  id: number;
  status: string;
  categories?: string | null;
  llm_mode?: string | null;
  llm_model?: string | null;
  documents?: DvCorrectionRunDocument[];
  items?: DvCorrectionItem[];
}

export interface DvCorrectionCreatePayload {
  document_ids: number[];
  categories?: string[] | null;
  llm_mode?: string;
  llm_model?: string | null;
}

export interface DvCorrectionReport {
  run_id: number;
  status: string;
  report_markdown: string;
}
