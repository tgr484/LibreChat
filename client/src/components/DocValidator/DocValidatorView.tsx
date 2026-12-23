import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSetRecoilState } from 'recoil';
import { Constants } from 'librechat-data-provider';
import { Navigate, useNavigate } from 'react-router-dom';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Button,
  Label,
  Progress,
  Spinner,
  TextareaAutosize,
} from '@librechat/client';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  ListChecks,
  Loader2,
  MessageSquare,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { DvAskTurn, DvCorrectionItem, DvProfile, DvProfileRole, DvRun } from './types';
import type { TranslationKeys } from '~/hooks';
import {
  fetchDvCorrectionExportBlob,
  isBusy,
  useAskDvRunMutation,
  useCancelDvCorrectionMutation,
  useCancelDvRunMutation,
  useCreateDvCorrectionMutation,
  useCreateDvRunMutation,
  useDvCorrectionReportQuery,
  useDvCorrectionRunQuery,
  useDvCriteriaGroupQuery,
  useDvDocumentQuery,
  useDvPackagePreviewQuery,
  useDvProfilesQuery,
  useDvRunQuery,
  usePatchDvCorrectionItemMutation,
  useUploadDvDocumentMutation,
} from './api';
import { useAuthContext, useDocumentTitle, useLocalize } from '~/hooks';
import CorrectionReportDialog from './CorrectionReportDialog';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import { useGetStartupConfig } from '~/data-provider';
import { mcpValuesAtomFamily } from '~/store';
import { dvStateFamily } from './state';
import { cn } from '~/utils';
import store from '~/store';

const ACCEPTED = '.pdf,.docx,.xlsx,.pptx';

const STATUS_KEYS: Record<string, TranslationKeys> = {
  pending: 'com_docvalidator_status_pending',
  converting: 'com_docvalidator_status_converting',
  done: 'com_docvalidator_status_done',
  // DocValidator settles runs as 'completed', not 'done' — without this the
  // badge falls back to "pending" and the panel spins forever.
  completed: 'com_docvalidator_status_done',
  error: 'com_docvalidator_status_error',
  running: 'com_docvalidator_status_running',
  failed: 'com_docvalidator_status_failed',
  cancelling: 'com_docvalidator_status_cancelling',
  cancelled: 'com_docvalidator_status_cancelled',
};

const VERDICT_KEYS: Record<string, TranslationKeys> = {
  pass: 'com_docvalidator_verdict_pass',
  partial: 'com_docvalidator_verdict_partial',
  fail: 'com_docvalidator_verdict_fail',
  error: 'com_docvalidator_verdict_error',
  pending: 'com_docvalidator_verdict_pending',
  running: 'com_docvalidator_verdict_running',
};

/* Statuses the backend has settled: 'pending' rows are pre-inserted at run
   creation and 'running' is still in flight, so neither counts as progress. */
const DECIDED_STATUSES = new Set(['pass', 'partial', 'fail', 'error']);

const CORRECTION_CATEGORY_KEYS: Record<string, TranslationKeys> = {
  spelling: 'com_docvalidator_corr_cat_spelling',
  punctuation: 'com_docvalidator_corr_cat_punctuation',
  logic: 'com_docvalidator_corr_cat_logic',
};

const CORRECTION_LOGIC_KEYS: Record<string, TranslationKeys> = {
  pending: 'com_docvalidator_corr_logic_pending',
  running: 'com_docvalidator_corr_logic_pending',
  done: 'com_docvalidator_corr_logic_done',
  truncated: 'com_docvalidator_corr_logic_truncated',
  error: 'com_docvalidator_corr_logic_error',
  skipped: 'com_docvalidator_corr_logic_skipped',
};

const CORRECTION_STATE_KEYS: Record<string, TranslationKeys> = {
  accepted: 'com_docvalidator_corr_state_accepted',
  rejected: 'com_docvalidator_corr_state_rejected',
};

const CORRECTION_CATEGORIES = ['spelling', 'punctuation', 'logic'] as const;

/* UI-решение: модуль исправлений и выбор профиля скрыты (один флоу валидации).
   Код сохранён — флаги возвращают блоки без переписывания. */
const SHOW_CORRECTION_MODULE = false;
const SHOW_PROFILE_PICKER = false;

/* The service's classifier keys get full display names here (`kp` is the work
   schedule, not "commercial offer"); anything else falls back to the service
   label. */
const ROLE_NAME_KEYS: Record<string, TranslationKeys> = {
  tz: 'com_docvalidator_role_tz',
  kp: 'com_docvalidator_role_kp',
  presentation: 'com_docvalidator_role_presentation',
};

function roleDisplayName(
  localize: ReturnType<typeof useLocalize>,
  key: string,
  label?: string,
): string {
  const nameKey = ROLE_NAME_KEYS[key];
  return nameKey ? localize(nameKey) : label || key;
}

/** Rough remaining time from polling samples of a monotonic counter: speed =
    Δdone/Δtime over the last samples, ETA = (total-done)/speed. Null until two
    samples show actual movement — guessing from zero progress would be noise. */
function useEtaSeconds(
  done: number | null | undefined,
  total: number | null | undefined,
  busy: boolean,
): number | null {
  const samples = useRef<Array<{ t: number; done: number }>>([]);
  const lastDone = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!busy) {
      samples.current = [];
      lastDone.current = undefined;
      return;
    }
    const current = done ?? 0;
    if (lastDone.current !== current) {
      samples.current.push({ t: Date.now(), done: current });
      if (samples.current.length > 8) {
        samples.current.shift();
      }
      lastDone.current = current;
    }
  }, [busy, done]);

  if (!busy || done == null || total == null || total <= 0 || samples.current.length < 2) {
    return null;
  }
  const first = samples.current[0];
  const last = samples.current[samples.current.length - 1];
  const elapsed = (last.t - first.t) / 1000;
  const progressed = last.done - first.done;
  if (elapsed <= 0 || progressed <= 0) {
    return null;
  }
  const secondsLeft = (total - done) / (progressed / elapsed);
  return secondsLeft > 0 ? Math.round(secondsLeft) : null;
}

function formatEta(localize: ReturnType<typeof useLocalize>, seconds: number): string {
  return seconds < 60
    ? localize('com_docvalidator_eta_seconds', { n: Math.max(5, Math.round(seconds)) })
    : localize('com_docvalidator_eta_minutes', { n: Math.max(1, Math.round(seconds / 60)) });
}

/** Reference-docx layout: sections numbered 1, 2… in first-seen order (the
    service already returns rows sorted by `position`), criteria as N.M. */
function groupBySection<T>(
  items: T[],
  sectionOf: (item: T) => string | null | undefined,
): Array<{ section: string | null; items: T[] }> {
  const groups: Array<{ section: string | null; items: T[] }> = [];
  const indexByKey = new Map<string, number>();
  for (const item of items) {
    const section = sectionOf(item)?.trim() || null;
    const key = section ?? '';
    let at = indexByKey.get(key);
    if (at == null) {
      at = groups.length;
      indexByKey.set(key, at);
      groups.push({ section, items: [] });
    }
    groups[at].items.push(item);
  }
  return groups;
}

/** Fallback name when the export sends no Content-Disposition (service md path). */
function correctionExportName(originalFilename?: string): string {
  const base = (originalFilename || 'document').replace(/\.[^./\\]+$/, '');
  return `${base}_fixed.md`;
}

function Panel({
  children,
  className,
  ...rest
}: React.HTMLAttributes<HTMLElement> & { children: React.ReactNode }) {
  return (
    <section
      className={cn(
        'min-w-0 rounded-lg border border-border-light bg-surface-primary p-5',
        className,
      )}
      {...rest}
    >
      {children}
    </section>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-3 text-base font-semibold text-text-primary">{children}</h2>;
}

function StatusBadge({ status }: { status: string }) {
  const localize = useLocalize();
  const label = localize(STATUS_KEYS[status] ?? 'com_docvalidator_status_pending');
  let tone = 'text-text-secondary';
  if (status === 'done' || status === 'completed') {
    tone = 'text-status-success';
  } else if (status === 'error' || status === 'failed') {
    tone = 'text-status-error';
  }
  return <span className={cn('inline-flex items-center gap-1 text-sm', tone)}>{label}</span>;
}

function DocRow({
  id,
  status,
  filename,
  roles,
  selected,
  pagesDone,
  pagesTotal,
  onToggle,
  onRemove,
}: {
  id: number;
  status?: string;
  filename?: string;
  roles: DvProfileRole[];
  selected: string[];
  pagesDone?: number | null;
  pagesTotal?: number | null;
  onToggle: (id: number, roleKey: string) => void;
  onRemove: (id: number) => void;
}) {
  const localize = useLocalize();
  const ready = status === 'done';
  const converting = status != null && isBusy(status);
  const eta = useEtaSeconds(pagesDone, pagesTotal, converting);
  /* Only `page_count` is missing from the package preview: fetch the document
     once when conversion is done — the preview already polls the status, so a
     per-row poll would be N+1 requests per tick. */
  const { data } = useDvDocumentQuery(id, { enabled: id > 0 && ready, refetchInterval: false });

  return (
    <div className="flex flex-col gap-2 border-b border-border-light py-3 last:border-b-0">
      <div className="flex min-w-0 items-center gap-2">
        <FileText className="size-4 flex-shrink-0 text-text-secondary" aria-hidden="true" />
        <div className="min-w-0">
          <div className="truncate text-sm text-text-primary">
            {filename ?? data?.original_filename ?? localize('com_docvalidator_loading')}
          </div>
          <div className="flex items-center gap-2 text-xs text-text-secondary">
            {status == null ? <Spinner className="size-3" /> : <StatusBadge status={status} />}
            {ready && data?.page_count != null && (
              <span>
                {data.page_count} {localize('com_docvalidator_pages')}
              </span>
            )}
          </div>
          {converting && (
            <div className="mt-1 flex items-center gap-2 text-xs text-text-secondary">
              {pagesTotal != null && pagesTotal > 0 ? (
                <>
                  <Progress
                    value={Math.min(100, Math.round(((pagesDone ?? 0) / pagesTotal) * 100))}
                    className="h-1.5 w-24"
                    aria-label={localize('com_docvalidator_status_converting')}
                  />
                  <span className="tabular-nums">
                    {pagesDone ?? 0}/{pagesTotal} {localize('com_docvalidator_pages')}
                  </span>
                </>
              ) : (
                <Spinner className="size-3" />
              )}
              {eta != null && (
                <span className="text-text-muted">
                  {localize('com_docvalidator_eta_left', { time: formatEta(localize, eta) })}
                </span>
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => onRemove(id)}
          aria-label={localize('com_docvalidator_remove')}
          title={localize('com_docvalidator_remove')}
          className="ml-auto flex-shrink-0 rounded-md p-1.5 text-text-muted transition-colors hover:bg-surface-secondary hover:text-text-primary"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-text-secondary">{localize('com_docvalidator_role')}</span>
        <div className="flex flex-wrap items-center gap-2">
          {roles.map((item) => {
            const active = selected.includes(item.key);
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={active}
                disabled={!ready}
                onClick={() => onToggle(id, item.key)}
                className={cn(
                  'rounded-full border px-3 py-1 text-xs transition-colors disabled:opacity-50',
                  active
                    ? 'border-border-medium bg-surface-primary text-text-primary'
                    : 'border-transparent bg-surface-tertiary text-text-secondary',
                )}
              >
                {roleDisplayName(localize, item.key, item.label)}
                {item.required ? ' *' : ''}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function RunPanel({
  run,
  webURL,
  criteriaCount,
  onNewRun,
}: {
  run: DvRun | undefined;
  webURL?: string;
  criteriaCount?: number;
  onNewRun: () => void;
}) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const setPendingText = useSetRecoilState(store.pendingComposerTextByConvoId(Constants.NEW_CONVO));
  const setMcpValues = useSetAtom(mcpValuesAtomFamily(Constants.NEW_CONVO));
  const cancelMutation = useCancelDvRunMutation();

  const askInChat = useCallback(() => {
    if (!run) {
      return;
    }
    setMcpValues(['docvalidator']);
    setPendingText(localize('com_docvalidator_ask_prompt', { runId: run.id }));
    navigate('/c/new');
  }, [localize, navigate, run, setMcpValues, setPendingText]);

  /* Hooks before the early return: ETA over polling samples of the settled
     criterion counter (same trick as the per-document recognition progress). */
  const runCompleted = run?.results?.filter((entry) => DECIDED_STATUSES.has(entry.status)).length;
  const runBusy = run != null && isBusy(run.status);
  const runEta = useEtaSeconds(runCompleted, criteriaCount, runBusy);

  if (!run) {
    return null;
  }
  const finished = !isBusy(run.status);
  const cancellable = isBusy(run.status);
  const cancelError = cancelMutation.error as { response?: { data?: { error?: string } } } | null;
  const results = run.results ?? [];
  const completed = runCompleted ?? 0;
  const percent =
    criteriaCount && criteriaCount > 0
      ? Math.min(100, Math.round((completed / criteriaCount) * 100))
      : 0;
  return (
    <Panel>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <SectionTitle>
          {localize('com_docvalidator_run')} #{run.id}
        </SectionTitle>
        <div className="flex flex-wrap items-center gap-3">
          {!finished && <Spinner className="size-4 text-text-secondary" />}
          <StatusBadge status={run.status} />
          {cancellable && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={cancelMutation.isLoading || run.status === 'cancelling'}
              onClick={() => cancelMutation.mutate(run.id)}
              data-testid="docvalidator-stop-run"
            >
              {cancelMutation.isLoading ? (
                <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Square className="mr-1.5 size-4" aria-hidden="true" />
              )}
              {localize('com_docvalidator_stop')}
            </Button>
          )}
          {webURL && (
            <a
              className="text-text-link inline-flex items-center gap-1 text-sm hover:underline"
              href={`${webURL}/runs/${run.id}`}
              target="_blank"
              rel="noreferrer"
            >
              {localize('com_docvalidator_open_in_web')}
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </a>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={askInChat}
            data-testid="docvalidator-ask-in-chat"
          >
            <MessageSquare className="mr-1.5 size-4" aria-hidden="true" />
            {localize('com_docvalidator_ask_in_chat')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onNewRun}
            disabled={!finished}
            data-testid="docvalidator-new-run"
          >
            <RotateCcw className="mr-1.5 size-4" aria-hidden="true" />
            {localize('com_docvalidator_new_run')}
          </Button>
        </div>
      </div>
      {cancelError?.response?.data?.error && (
        <p className="mb-3 inline-flex items-center gap-1.5 text-sm text-status-error">
          <AlertCircle className="size-4" aria-hidden="true" />
          {cancelError.response.data.error}
        </p>
      )}
      {!finished && (
        <div className="mb-4 flex flex-col gap-1.5" data-testid="docvalidator-progress">
          <div className="flex items-center justify-between text-xs text-text-secondary">
            <span>{localize('com_docvalidator_run_progress')}</span>
            {criteriaCount != null && criteriaCount > 0 ? (
              <span className="flex items-center gap-2">
                <span>
                  {completed} / {criteriaCount}
                </span>
                {runEta != null && (
                  <span className="text-text-muted">
                    {localize('com_docvalidator_eta_left', { time: formatEta(localize, runEta) })}
                  </span>
                )}
              </span>
            ) : null}
          </div>
          <Progress value={percent} aria-label={localize('com_docvalidator_run_progress')} />
        </div>
      )}
      {finished && results.length === 0 && (
        <p className="text-sm text-text-secondary">{localize('com_docvalidator_report_empty')}</p>
      )}
      {results.length > 0 && (
        <div className="flex flex-col gap-4">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] table-fixed text-left text-sm">
              <thead className="border-b border-border-medium text-xs text-text-secondary">
                <tr>
                  <th className="w-14 px-2 py-2 font-medium">
                    {localize('com_docvalidator_col_num')}
                  </th>
                  <th className="w-[42%] px-2 py-2 font-medium">
                    {localize('com_docvalidator_col_item')}
                  </th>
                  <th className="w-32 px-2 py-2 font-medium">
                    {localize('com_docvalidator_col_status')}
                  </th>
                  <th className="px-2 py-2 font-medium">
                    {localize('com_docvalidator_col_comment')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-light">
                {groupBySection(results, (entry) => entry.criterion_section).map(
                  (group, sectionIndex) => (
                    <Fragment key={group.section ?? 'no-section'}>
                      <tr className="bg-surface-secondary" data-testid="docvalidator-section-row">
                        <td colSpan={4} className="px-2 py-2 font-semibold text-text-primary">
                          {sectionIndex + 1}{' '}
                          {group.section ?? localize('com_docvalidator_no_section')}
                        </td>
                      </tr>
                      {group.items.map((entry, itemIndex) => {
                        const bad = entry.status === 'fail' || entry.status === 'error';
                        const ok = entry.status === 'pass';
                        const verdictKey = VERDICT_KEYS[entry.status];
                        const judged =
                          entry.judge_status != null && entry.judge_status !== 'skipped';
                        const description =
                          entry.criterion_description &&
                          entry.criterion_description !== entry.criterion_title
                            ? entry.criterion_description
                            : null;
                        return (
                          <tr key={entry.criterion_id}>
                            <td className="px-2 py-3 align-top text-xs tabular-nums text-text-muted">
                              {sectionIndex + 1}.{itemIndex + 1}
                            </td>
                            <td className="break-words px-2 py-3 align-top text-text-primary">
                              {entry.criterion_title ?? `#${entry.criterion_id}`}
                              {description && (
                                <div className="mt-1 text-xs text-text-secondary">
                                  {description}
                                </div>
                              )}
                            </td>
                            <td
                              className={cn(
                                'break-words px-2 py-3 align-top',
                                bad && 'text-status-error',
                                ok && 'text-status-success',
                                !bad && !ok && 'text-text-secondary',
                              )}
                            >
                              {verdictKey ? localize(verdictKey) : entry.status}
                            </td>
                            <td className="break-words px-2 py-3 align-top text-text-secondary">
                              <div className="flex flex-col gap-1">
                                {entry.evidence_quote && (
                                  <div className="italic">…{entry.evidence_quote}…</div>
                                )}
                                {entry.defect_quote && (
                                  <div className="text-status-error">
                                    {localize('com_docvalidator_defect')} {entry.defect_quote}
                                  </div>
                                )}
                                {entry.recommendation && (
                                  <div>
                                    {localize('com_docvalidator_recommendation')}{' '}
                                    {entry.recommendation}
                                  </div>
                                )}
                                {judged && (
                                  <span
                                    className={cn(
                                      'inline-block w-fit rounded-full border border-border-light px-2 py-0.5 text-[11px]',
                                      entry.judge_status === 'overturn'
                                        ? 'text-status-error'
                                        : 'text-text-muted',
                                    )}
                                  >
                                    {entry.judge_status === 'overturn'
                                      ? localize('com_docvalidator_judge_overturned')
                                      : localize('com_docvalidator_judge', {
                                          status: entry.judge_status,
                                        })}
                                  </span>
                                )}
                                {judged && entry.judge_comment && (
                                  <div className="text-xs">{entry.judge_comment}</div>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </Fragment>
                  ),
                )}
              </tbody>
            </table>
          </div>
          {finished && (
            <div data-testid="docvalidator-run-summary">
              <SectionTitle>{localize('com_docvalidator_summary_title')}</SectionTitle>
              {(() => {
                const summaryGroups = groupBySection(
                  results.filter((entry) => entry.status === 'fail' || entry.status === 'partial'),
                  (entry) => entry.criterion_section,
                );
                if (summaryGroups.length === 0) {
                  return (
                    <p className="text-sm text-text-secondary">
                      {localize('com_docvalidator_no_findings')}
                    </p>
                  );
                }
                const allSections = groupBySection(results, (entry) => entry.criterion_section);
                return (
                  <ul className="flex flex-col gap-3">
                    {summaryGroups.map((group) => {
                      const sectionIndex = allSections.findIndex(
                        (candidate) => candidate.section === group.section,
                      );
                      return (
                        <li key={group.section ?? 'no-section'} className="flex flex-col gap-1">
                          <div className="text-sm font-semibold text-text-primary">
                            {sectionIndex + 1}{' '}
                            {group.section ?? localize('com_docvalidator_no_section')}
                          </div>
                          {group.items.map((entry, itemIndex) => {
                            const position =
                              allSections[sectionIndex].items.findIndex(
                                (candidate) => candidate.criterion_id === entry.criterion_id,
                              ) + 1;
                            const note =
                              entry.recommendation ||
                              entry.defect_quote ||
                              localize('com_docvalidator_no_findings');
                            return (
                              <div
                                key={entry.criterion_id}
                                className="flex gap-2 text-sm text-text-secondary"
                              >
                                <span className="flex-shrink-0 text-xs tabular-nums text-text-muted">
                                  {sectionIndex + 1}.{position > 0 ? position : itemIndex + 1}
                                </span>
                                <span className="min-w-0">
                                  <span className="text-text-primary">
                                    {entry.criterion_title ?? `#${entry.criterion_id}`}
                                  </span>
                                  {' — '}
                                  {note}
                                </span>
                              </div>
                            );
                          })}
                        </li>
                      );
                    })}
                  </ul>
                );
              })()}
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

function QaPanel({ runId, userId }: { runId: number; userId: string }) {
  const localize = useLocalize();
  const state = useAtomValue(dvStateFamily(userId));
  const [qa, setQa] = useAtom(state.qa);
  const [question, setQuestion] = useState('');
  const askMutation = useAskDvRunMutation();

  /* A branch belongs to one run; switching runs starts a fresh thread instead of
     leaking another run's history into the request. */
  const branch = useMemo(() => (qa.runId === runId ? qa.messages : []), [qa, runId]);

  const send = useCallback(() => {
    const text = question.trim();
    if (!text || askMutation.isLoading) {
      return;
    }
    /* The server rejects more than 12 history turns (ASK_HISTORY_LIMIT); send
       only the tail, or the thread dies with a 400 from the 13th question on. */
    const history: DvAskTurn[] = branch
      .slice(-12)
      .map(({ role, content }) => ({ role, content: content.slice(0, 4000) }));
    setQa({ runId, messages: [...branch, { role: 'user', content: text }] });
    setQuestion('');
    askMutation.mutate(
      { runId, payload: { question: text, history } },
      {
        onSuccess: (res) => {
          setQa((prev) => {
            if (prev.runId !== runId) {
              return prev;
            }
            return {
              runId,
              messages: [...prev.messages, { role: 'assistant', content: res.answer }],
            };
          });
        },
      },
    );
  }, [askMutation, branch, question, runId, setQa]);

  const askError = askMutation.error as { response?: { data?: { error?: string } } } | null;

  return (
    <Panel>
      <SectionTitle>{localize('com_docvalidator_qa_title')}</SectionTitle>
      {branch.length === 0 ? (
        <p className="py-2 text-sm text-text-secondary">{localize('com_docvalidator_qa_empty')}</p>
      ) : (
        <ul className="mb-3 flex flex-col gap-2">
          {branch.map((turn, index) => (
            <li
              key={index}
              className={cn('flex', turn.role === 'user' ? 'justify-end' : 'justify-start')}
            >
              <div
                className={cn(
                  'max-w-[85%] whitespace-pre-wrap break-words rounded-md px-3 py-2 text-sm',
                  turn.role === 'user'
                    ? 'bg-surface-secondary text-text-primary'
                    : 'text-text-primary',
                )}
              >
                {turn.content}
              </div>
            </li>
          ))}
        </ul>
      )}
      {askMutation.isLoading && (
        <p className="mb-2 inline-flex items-center gap-1.5 text-sm text-text-secondary">
          <Spinner className="size-3.5" />
          {localize('com_docvalidator_qa_thinking')}
        </p>
      )}
      {askError?.response?.data?.error && (
        <p className="mb-2 inline-flex items-center gap-1.5 text-sm text-status-error">
          <AlertCircle className="size-4" aria-hidden="true" />
          {askError.response.data.error}
        </p>
      )}
      <div className="flex items-end gap-2">
        <TextareaAutosize
          value={question}
          maxLength={4000}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              send();
            }
          }}
          placeholder={localize('com_docvalidator_qa_placeholder')}
          aria-label={localize('com_docvalidator_qa_title')}
          minRows={2}
          className="min-w-0 flex-1 resize-none rounded-md border border-border-medium bg-surface-primary px-3 py-2 text-sm text-text-primary placeholder:text-text-muted"
        />
        <Button
          type="button"
          variant="submit"
          size="sm"
          disabled={!question.trim() || askMutation.isLoading}
          onClick={send}
          data-testid="docvalidator-qa-send"
        >
          {askMutation.isLoading ? (
            <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
          ) : (
            <Send className="mr-1.5 size-4" aria-hidden="true" />
          )}
          {localize('com_docvalidator_qa_send')}
        </Button>
      </div>
    </Panel>
  );
}

function CorrectionPanel({
  userId,
  llmMode,
  readyDocs,
}: {
  userId: string;
  llmMode: 'reasoning' | 'no_thinking';
  readyDocs: Array<{ id: number; filename: string }>;
}) {
  const localize = useLocalize();
  const state = useAtomValue(dvStateFamily(userId));
  const [corrRunId, setCorrRunId] = useAtom(state.corrRunId);
  const [categories, setCategories] = useState<
    Record<(typeof CORRECTION_CATEGORIES)[number], boolean>
  >({
    spelling: true,
    punctuation: true,
    logic: true,
  });
  const [acceptingAll, setAcceptingAll] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportSkipped, setExportSkipped] = useState<number | null>(null);
  const [reportOpen, setReportOpen] = useState(false);

  const createMutation = useCreateDvCorrectionMutation();
  const runQuery = useDvCorrectionRunQuery(corrRunId ?? 0, { enabled: corrRunId != null });
  const cancelMutation = useCancelDvCorrectionMutation();
  const patchMutation = usePatchDvCorrectionItemMutation();

  const run = runQuery.data;
  const busy = isBusy(run?.status);
  const finished = run != null && !busy;
  const completed = run?.status === 'completed';
  const reportQuery = useDvCorrectionReportQuery(corrRunId ?? 0, completed);

  const selectedCategories = CORRECTION_CATEGORIES.filter((category) => categories[category]);
  const canStart =
    readyDocs.length > 0 && selectedCategories.length > 0 && !createMutation.isLoading && !busy;

  const startCorrection = useCallback(() => {
    if (!canStart) {
      return;
    }
    createMutation.mutate(
      {
        document_ids: readyDocs.map((doc) => doc.id),
        categories: selectedCategories,
        llm_mode: llmMode,
      },
      { onSuccess: (created) => setCorrRunId(created.id) },
    );
  }, [canStart, createMutation, llmMode, readyDocs, selectedCategories, setCorrRunId]);

  const documents = run?.documents ?? [];
  const items = run?.items ?? [];
  const totalUnits = documents.reduce((sum, doc) => sum + (doc.units_total || 0), 0);
  const doneUnits = documents.reduce((sum, doc) => sum + (doc.units_done || 0), 0);
  const pendingVerified = items.filter((item) => item.verified && item.state === 'pending');

  const acceptAll = useCallback(async () => {
    setAcceptingAll(true);
    for (const item of pendingVerified) {
      try {
        await patchMutation.mutateAsync({
          runId: corrRunId as number,
          itemId: item.id,
          state: 'accepted',
        });
      } catch {
        break;
      }
    }
    setAcceptingAll(false);
  }, [corrRunId, patchMutation, pendingVerified]);

  const exportDocument = useCallback(
    async (documentId: number, originalFilename?: string) => {
      if (corrRunId == null) {
        return;
      }
      setExportError(null);
      setExportSkipped(null);
      try {
        const { blob, filename, skipped } = await fetchDvCorrectionExportBlob(
          corrRunId,
          documentId,
        );
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename || correctionExportName(originalFilename);
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        if (skipped > 0) {
          setExportSkipped(skipped);
        }
      } catch {
        setExportError(localize('com_docvalidator_status_error'));
      }
    },
    [corrRunId, localize],
  );

  const createError = createMutation.error as { response?: { data?: { error?: string } } } | null;
  const patchError = patchMutation.error as { response?: { data?: { error?: string } } } | null;
  const cancelError = cancelMutation.error as { response?: { data?: { error?: string } } } | null;

  return (
    <Panel>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <SectionTitle>{localize('com_docvalidator_corr_title')}</SectionTitle>
        <div className="flex flex-wrap items-center gap-3">
          {run != null && <StatusBadge status={run.status} />}
          {busy && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={cancelMutation.isLoading || run?.status === 'cancelling'}
              onClick={() => cancelMutation.mutate(corrRunId as number)}
              data-testid="docvalidator-corr-stop"
            >
              {cancelMutation.isLoading ? (
                <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Square className="mr-1.5 size-4" aria-hidden="true" />
              )}
              {localize('com_docvalidator_stop')}
            </Button>
          )}
        </div>
      </div>
      <p className="mb-4 text-sm text-text-secondary">{localize('com_docvalidator_corr_intro')}</p>

      <div className="mb-4 flex flex-col gap-2">
        <span className="text-xs text-text-secondary">
          {localize('com_docvalidator_corr_categories')}
        </span>
        <div className="flex flex-wrap items-center gap-4">
          {CORRECTION_CATEGORIES.map((category) => (
            <label key={category} className="flex items-center gap-2 text-sm text-text-primary">
              <input
                type="checkbox"
                className="size-4 rounded border-border-medium"
                checked={categories[category]}
                disabled={busy}
                onChange={() => setCategories((prev) => ({ ...prev, [category]: !prev[category] }))}
              />
              {localize(CORRECTION_CATEGORY_KEYS[category])}
            </label>
          ))}
        </div>
      </div>

      <Button
        type="button"
        variant="submit"
        size="sm"
        disabled={!canStart}
        onClick={startCorrection}
        data-testid="docvalidator-corr-start"
      >
        {createMutation.isLoading ? (
          <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
        ) : (
          <Sparkles className="mr-1.5 size-4" aria-hidden="true" />
        )}
        {localize('com_docvalidator_corr_start')}
      </Button>

      {createError?.response?.data?.error && (
        <p className="mt-2 inline-flex items-center gap-1.5 text-sm text-status-error">
          <AlertCircle className="size-4" aria-hidden="true" />
          {createError.response.data.error}
        </p>
      )}
      {cancelError?.response?.data?.error && (
        <p className="mt-2 inline-flex items-center gap-1.5 text-sm text-status-error">
          <AlertCircle className="size-4" aria-hidden="true" />
          {cancelError.response.data.error}
        </p>
      )}

      {busy && (
        <div className="mt-4 flex flex-col gap-2" data-testid="docvalidator-corr-progress">
          <div className="flex items-center gap-2 text-sm text-text-secondary">
            <Spinner className="size-3.5" />
            {localize('com_docvalidator_corr_progress', { done: doneUnits, total: totalUnits })}
          </div>
          <ul className="flex flex-col gap-1">
            {documents.map((doc) => (
              <li key={doc.document_id} className="flex flex-wrap items-center gap-2 text-xs">
                <span className="min-w-0 truncate text-text-primary">
                  {doc.original_filename ?? `#${doc.document_id}`}
                </span>
                <span className="text-text-muted">
                  {doc.units_done}/{doc.units_total}
                </span>
                {CORRECTION_LOGIC_KEYS[doc.logic_status] && (
                  <span className="text-text-secondary">
                    {localize(CORRECTION_LOGIC_KEYS[doc.logic_status])}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {finished && items.length === 0 && (
        <p className="mt-4 text-sm text-text-secondary">
          {localize('com_docvalidator_corr_items_empty')}
        </p>
      )}

      {finished && items.length > 0 && (
        <div className="mt-4 flex flex-col gap-3">
          {pendingVerified.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={acceptingAll || patchMutation.isLoading}
              onClick={() => void acceptAll()}
              data-testid="docvalidator-corr-accept-all"
            >
              {acceptingAll ? (
                <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="mr-1.5 size-4" aria-hidden="true" />
              )}
              {localize('com_docvalidator_corr_accept_all')}
            </Button>
          )}
          {patchError?.response?.data?.error && (
            <p className="inline-flex items-center gap-1.5 text-sm text-status-error">
              <AlertCircle className="size-4" aria-hidden="true" />
              {patchError.response.data.error}
            </p>
          )}
          <ul className="flex flex-col gap-3">
            {items.map((item) => (
              <CorrectionItemCard
                key={item.id}
                item={item}
                busy={patchMutation.isLoading}
                onAccept={() =>
                  patchMutation.mutate({
                    runId: corrRunId as number,
                    itemId: item.id,
                    state: 'accepted',
                  })
                }
                onReject={() =>
                  patchMutation.mutate({
                    runId: corrRunId as number,
                    itemId: item.id,
                    state: 'rejected',
                  })
                }
              />
            ))}
          </ul>
        </div>
      )}

      {finished && documents.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {documents.map((doc) => (
            <Button
              key={doc.document_id}
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void exportDocument(doc.document_id, doc.original_filename)}
              data-testid={`docvalidator-corr-export-${doc.document_id}`}
            >
              <Download className="mr-1.5 size-4" aria-hidden="true" />
              {localize('com_docvalidator_corr_export', {
                filename: doc.original_filename ?? `#${doc.document_id}`,
              })}
            </Button>
          ))}
        </div>
      )}
      {exportError && (
        <p className="mt-2 inline-flex items-center gap-1.5 text-sm text-status-error">
          <AlertCircle className="size-4" aria-hidden="true" />
          {exportError}
        </p>
      )}
      {exportSkipped != null && (
        <p
          className="mt-2 inline-flex items-center gap-1.5 text-sm text-status-warning"
          data-testid="docvalidator-corr-export-skipped"
        >
          <AlertTriangle className="size-4" aria-hidden="true" />
          {localize('com_docvalidator_corr_export_skipped', { count: exportSkipped })}
        </p>
      )}

      {completed && reportQuery.data?.report_markdown && (
        <div className="mt-4">
          <SectionTitle>{localize('com_docvalidator_corr_report_title')}</SectionTitle>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setReportOpen(true)}
            data-testid="docvalidator-corr-open-report"
          >
            <FileText className="mr-1.5 size-4" aria-hidden="true" />
            {localize('com_docvalidator_corr_open_report')}
          </Button>
          <CorrectionReportDialog
            open={reportOpen}
            onOpenChange={setReportOpen}
            reportMarkdown={reportQuery.data.report_markdown}
            items={items}
          />
        </div>
      )}
    </Panel>
  );
}

function CorrectionItemCard({
  item,
  busy,
  onAccept,
  onReject,
}: {
  item: DvCorrectionItem;
  busy: boolean;
  onAccept: () => void;
  onReject: () => void;
}) {
  const localize = useLocalize();
  const isPending = item.state === 'pending';
  const verified = !!item.verified;
  const categoryKey = CORRECTION_CATEGORY_KEYS[item.category];
  return (
    <li className="flex flex-col gap-2 rounded-md border border-border-light bg-surface-primary p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full border border-border-light px-2 py-0.5 text-[11px] text-text-secondary">
          {categoryKey ? localize(categoryKey) : item.category}
        </span>
        {item.unit_no > 0 && (
          <span className="text-[11px] tabular-nums text-text-muted">#{item.unit_no}</span>
        )}
        <span className={cn('text-[11px]', verified ? 'text-status-success' : 'text-status-error')}>
          {localize(
            verified ? 'com_docvalidator_corr_verified' : 'com_docvalidator_corr_unverified',
          )}
        </span>
        {!isPending && (
          <span className="ml-auto text-[11px] text-text-secondary">
            {CORRECTION_STATE_KEYS[item.state]
              ? localize(CORRECTION_STATE_KEYS[item.state])
              : item.state}
          </span>
        )}
      </div>
      <div className="flex flex-col gap-1 text-sm">
        <div className="flex items-baseline gap-2">
          <span className="w-12 flex-shrink-0 text-xs text-text-muted">
            {localize('com_docvalidator_corr_before')}
          </span>
          <span className="min-w-0 break-words font-mono text-text-secondary line-through">
            {item.before}
          </span>
        </div>
        <div className="flex items-baseline gap-2">
          <span className="w-12 flex-shrink-0 text-xs text-text-muted">
            {localize('com_docvalidator_corr_after')}
          </span>
          <span className="min-w-0 break-words font-mono text-text-primary">
            {item.after || '∅'}
          </span>
        </div>
        {item.comment && (
          <p className="mt-1 pl-14 text-xs italic text-text-secondary">{item.comment}</p>
        )}
      </div>
      {isPending && !verified && (
        <p
          className="inline-flex items-start gap-1.5 text-xs text-status-warning"
          data-testid={`docvalidator-corr-item-${item.id}-unverified-note`}
        >
          <AlertTriangle className="mt-0.5 size-3.5 flex-shrink-0" aria-hidden="true" />
          {localize('com_docvalidator_corr_unverified_note')}
        </p>
      )}
      {isPending && verified && (
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="submit"
            size="sm"
            disabled={busy}
            onClick={onAccept}
            data-testid={`docvalidator-corr-item-${item.id}-accept`}
          >
            <CheckCircle2 className="mr-1.5 size-4" aria-hidden="true" />
            {localize('com_docvalidator_corr_accept')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={onReject}
            data-testid={`docvalidator-corr-item-${item.id}-reject`}
          >
            <X className="mr-1.5 size-4" aria-hidden="true" />
            {localize('com_docvalidator_corr_reject')}
          </Button>
        </div>
      )}
    </li>
  );
}

export default function DocValidatorView() {
  const { user } = useAuthContext();
  return user?.id ? <DocValidatorWorkspace key={user.id} userId={user.id} /> : null;
}

function DocValidatorWorkspace({ userId }: { userId: string }) {
  const localize = useLocalize();
  const { data: startupConfig, isLoading: configLoading } = useGetStartupConfig();
  const enabled = startupConfig?.docvalidatorEnabled === true;
  const webURL = startupConfig?.docvalidatorWebURL;

  const state = useAtomValue(dvStateFamily(userId));
  const [docIds, setDocIds] = useAtom(state.docIds);
  const [roles, setRoles] = useAtom(state.roles);
  const [profileKey, setProfileKey] = useAtom(state.profileKey);
  const [runId, setRunId] = useAtom(state.runId);
  const setQa = useSetAtom(state.qa);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const profilesQuery = useDvProfilesQuery({ enabled });
  const uploadMutation = useUploadDvDocumentMutation();
  const createRunMutation = useCreateDvRunMutation();
  const runQuery = useDvRunQuery(runId ?? 0, { enabled: enabled && runId != null });
  const previewQuery = useDvPackagePreviewQuery(profileKey, docIds);
  const preview = previewQuery.data;
  const previewDocsById = useMemo(
    () => new Map((preview?.documents ?? []).map((doc) => [doc.document_id, doc])),
    [preview],
  );

  useDocumentTitle(`${localize('com_docvalidator_title')} | LibreChat`);

  const profiles = useMemo(() => profilesQuery.data ?? [], [profilesQuery.data]);
  const selectedProfile = useMemo<DvProfile | undefined>(
    () => profiles.find((profile) => profile.key === profileKey),
    [profileKey, profiles],
  );
  const criteriaQuery = useDvCriteriaGroupQuery(selectedProfile?.group_id);
  const criteria = criteriaQuery.data?.criteria ?? [];

  const [uploading, setUploading] = useState(false);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [dragActive, setDragActive] = useState(false);

  const handleFiles = useCallback(
    async (files: FileList | null) => {
      if (!files || files.length === 0) {
        return;
      }
      setUploading(true);
      setUploadErrors([]);
      const list = Array.from(files);
      /* One shared useMutation only reflects the LAST call's error, so track
         per-file outcomes here: a partial failure must not look like success. */
      const results = await Promise.allSettled(
        list.map((file) => uploadMutation.mutateAsync(file)),
      );
      const failures: string[] = [];
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          const doc = result.value;
          setDocIds((prev) => (prev.includes(doc.id) ? prev : [...prev, doc.id]));
          return;
        }
        const message = (result.reason as { response?: { data?: { error?: string } } })?.response
          ?.data?.error;
        failures.push(message ? `${list[index].name}: ${message}` : list[index].name);
      });
      setUploadErrors(failures);
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    },
    [setDocIds, uploadMutation],
  );

  /* One document per role (the service enforces it): selecting a role that
     another document already holds moves it here instead of failing the start. */
  const handleToggleRole = useCallback(
    (id: number, roleKey: string) => {
      setRoles((prev) => {
        const current = prev[id] ?? [];
        if (current.includes(roleKey)) {
          return { ...prev, [id]: current.filter((key) => key !== roleKey) };
        }
        const next: Record<number, string[]> = {};
        for (const [docId, keys] of Object.entries(prev)) {
          next[Number(docId)] = keys.filter((key) => key !== roleKey);
        }
        /* The target may have no entry yet (preview still loading or failed):
           create it, or the role lands on zero documents after being stripped
           from its previous holder. */
        next[id] = [...(next[id] ?? []), roleKey];
        return next;
      });
    },
    [setRoles],
  );

  /* Removing drops the document from the package only — the file stays in the
     DocValidator library and can be re-added by a new upload. */
  const handleRemoveDoc = useCallback(
    (id: number) => {
      setDocIds((prev) => prev.filter((item) => item !== id));
      setRoles((prev) => {
        if (!(id in prev)) {
          return prev;
        }
        const next = { ...prev };
        delete next[id];
        return next;
      });
    },
    [setDocIds, setRoles],
  );

  const handleClearDocs = useCallback(() => {
    setDocIds([]);
    setRoles({});
  }, [setDocIds, setRoles]);

  /* Seed auto-detected roles once, and only from documents whose conversion is
     done: a still-converting document answers with empty roles, so creating its
     key early would freeze it empty forever. Once done — even with legitimately
     empty roles (nothing recognized) — the key is written once; a key already
     present, including one emptied by a manual edit, is never touched again.
     A role already held by another document is skipped: duplicates would fail
     the start with "роль уже занята". */
  useEffect(() => {
    const docs = preview?.documents;
    if (!docs) {
      return;
    }
    setRoles((prev) => {
      let changed = false;
      const next = { ...prev };
      const taken = new Set<string>();
      for (const keys of Object.values(next)) {
        for (const key of keys) {
          taken.add(key);
        }
      }
      for (const doc of docs) {
        if (doc.conversion_status === 'done' && !(doc.document_id in next)) {
          const fresh = doc.roles
            .map((role) => role.key)
            .filter((key) => (taken.has(key) ? false : taken.add(key)));
          next[doc.document_id] = fresh;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [preview, setRoles]);

  const requiredRoles = useMemo<Array<{ key: string; label: string }>>(() => {
    const withNames = (key: string, label?: string) => ({
      key,
      label: roleDisplayName(localize, key, label),
    });
    if (preview?.required && preview.required.length > 0) {
      return preview.required.map((role) => withNames(role.key, role.label));
    }
    return (selectedProfile?.roles ?? [])
      .filter((role) => role.required)
      .map((role) => withNames(role.key, role.label));
  }, [localize, preview, selectedProfile]);

  /* Coverage is computed locally from the chosen roles, so manual edits reflect
     immediately; the preview only supplies the covering document's filename. */
  const coverageRows = useMemo(() => {
    if (!preview) {
      return null;
    }
    return requiredRoles.map((role) => {
      const closerId = docIds.find((id) => (roles[id] ?? []).includes(role.key));
      return {
        key: role.key,
        label: role.label,
        covered: closerId != null,
        filename:
          closerId != null
            ? preview.documents.find((doc) => doc.document_id === closerId)?.filename
            : undefined,
      };
    });
  }, [docIds, preview, requiredRoles, roles]);

  const missingRoles = useMemo(
    () => (coverageRows ?? []).filter((row) => !row.covered),
    [coverageRows],
  );

  const allDocumentsDone = useMemo(() => {
    const docs = preview?.documents;
    if (!docs || docIds.length === 0) {
      return false;
    }
    return docIds.every(
      (id) => docs.find((doc) => doc.document_id === id)?.conversion_status === 'done',
    );
  }, [docIds, preview]);

  /* Correction mode runs over documents the recognition pipeline finished —
     the same readiness the document rows show (package preview status). */
  const readyDocs = useMemo(() => {
    const docs = preview?.documents ?? [];
    return docIds
      .map((id) => docs.find((doc) => doc.document_id === id))
      .filter((doc): doc is NonNullable<typeof doc> => !!doc && doc.conversion_status === 'done')
      .map((doc) => ({ id: doc.document_id, filename: doc.filename }));
  }, [docIds, preview]);

  const packageBlocked = !allDocumentsDone || missingRoles.length > 0;

  const canStart =
    !!selectedProfile &&
    runId == null &&
    docIds.length > 0 &&
    !createRunMutation.isLoading &&
    !packageBlocked;

  const startValidation = useCallback(() => {
    if (!canStart) {
      return;
    }
    const documents: Array<{ document_id: number; role_key: string | null }> = [];
    for (const id of docIds) {
      const selected = roles[id] ?? [];
      if (selected.length > 0) {
        for (const roleKey of selected) {
          documents.push({ document_id: id, role_key: roleKey });
        }
      } else {
        documents.push({ document_id: id, role_key: null });
      }
    }
    createRunMutation.mutate(
      { profile_key: profileKey, documents, llm_mode: 'no_thinking' },
      { onSuccess: (run) => setRunId(run.id) },
    );
  }, [canStart, createRunMutation, docIds, profileKey, roles, setRunId]);

  const runError = createRunMutation.error as { response?: { data?: { error?: string } } } | null;

  const handleNewRun = useCallback(() => {
    setRunId(null);
    setQa({ runId: null, messages: [] });
  }, [setQa, setRunId]);

  useEffect(() => {
    if (profiles.length === 1 && !profileKey) {
      setProfileKey(profiles[0].key);
    }
  }, [profileKey, profiles, setProfileKey]);

  if (configLoading) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-presentation">
        <Spinner className="size-7 text-text-secondary" />
      </div>
    );
  }
  if (!enabled) {
    return <Navigate to="/c/new" replace />;
  }

  return (
    <div className="flex h-full w-full min-w-0 flex-col bg-presentation text-text-primary">
      <header className="z-20 flex min-h-14 w-full flex-shrink-0 items-center gap-3 border-b border-border-light bg-presentation px-4 py-3 md:px-6 lg:px-8">
        <OpenSidebar />
        <h1 className="text-base font-semibold">{localize('com_docvalidator_title')}</h1>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-4 py-6 md:px-8">
          <p className="text-sm text-text-secondary">{localize('com_docvalidator_intro')}</p>

          <Panel
            className={cn(dragActive && 'border-accent-primary ring-1 ring-accent-primary')}
            onDragEnter={(event) => {
              event.preventDefault();
              setDragActive(true);
            }}
            onDragOver={(event) => {
              event.preventDefault();
            }}
            onDragLeave={(event) => {
              /* dragleave fires when crossing into a child element: only clear
                 once the pointer actually left the panel. */
              if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
                return;
              }
              setDragActive(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              setDragActive(false);
              void handleFiles(event.dataTransfer.files);
            }}
          >
            <SectionTitle>{localize('com_docvalidator_documents')}</SectionTitle>
            <input
              ref={fileInputRef}
              type="file"
              accept={ACCEPTED}
              multiple
              className="hidden"
              onChange={(event) => void handleFiles(event.target.files)}
            />
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading ? (
                  <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Upload className="mr-1.5 size-4" aria-hidden="true" />
                )}
                {localize('com_docvalidator_upload')}
              </Button>
              <span className="text-xs text-text-muted">
                {localize('com_docvalidator_drop_hint')}
              </span>
              {docIds.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleClearDocs}
                  disabled={uploading}
                >
                  <Trash2 className="mr-1.5 size-4" aria-hidden="true" />
                  {localize('com_docvalidator_clear_docs')}
                </Button>
              )}
              <span className="text-xs text-text-muted">
                {localize('com_docvalidator_upload_hint')}
              </span>
            </div>
            {uploadErrors.length > 0 && (
              <div className="mt-2 flex flex-col gap-1 text-sm text-status-error">
                {uploadErrors.map((message) => (
                  <span key={message} className="inline-flex items-center gap-1.5">
                    <AlertCircle className="size-4 flex-shrink-0" aria-hidden="true" />
                    {message}
                  </span>
                ))}
              </div>
            )}
            {previewQuery.isError && (
              <p className="mt-2 inline-flex items-center gap-1.5 text-sm text-status-error">
                <AlertCircle className="size-4" aria-hidden="true" />
                {localize('com_docvalidator_status_error')}
                <button
                  type="button"
                  onClick={() => void previewQuery.refetch()}
                  className="text-text-link hover:underline"
                >
                  {localize('com_docvalidator_retry')}
                </button>
              </p>
            )}
            <div className="mt-3">
              {docIds.length === 0 ? (
                <p className="py-4 text-sm text-text-secondary">
                  {localize('com_docvalidator_no_documents')}
                </p>
              ) : (
                docIds.map((id) => {
                  const previewDoc = previewDocsById.get(id);
                  return (
                    <DocRow
                      key={id}
                      id={id}
                      status={previewDoc?.conversion_status}
                      filename={previewDoc?.filename}
                      pagesDone={previewDoc?.conv_pages_done}
                      pagesTotal={previewDoc?.conv_pages_total}
                      roles={selectedProfile?.roles ?? []}
                      selected={roles[id] ?? []}
                      onToggle={handleToggleRole}
                      onRemove={handleRemoveDoc}
                    />
                  );
                })
              )}
            </div>
          </Panel>

          {coverageRows && coverageRows.length > 0 && (
            <Panel>
              <SectionTitle>{localize('com_docvalidator_coverage')}</SectionTitle>
              <ul className="flex flex-col gap-2">
                {coverageRows.map((row) => (
                  <li key={row.key} className="flex min-w-0 items-center gap-2 text-sm">
                    {row.covered ? (
                      <CheckCircle2
                        className="size-4 flex-shrink-0 text-status-success"
                        aria-hidden="true"
                      />
                    ) : (
                      <AlertCircle
                        className="size-4 flex-shrink-0 text-status-error"
                        aria-hidden="true"
                      />
                    )}
                    <span className="font-medium text-text-primary">{row.label}</span>
                    <span className="text-text-secondary">
                      {localize(
                        row.covered
                          ? 'com_docvalidator_coverage_covered'
                          : 'com_docvalidator_coverage_missing',
                      )}
                    </span>
                    {row.covered && row.filename && (
                      <span className="min-w-0 truncate text-text-secondary">{row.filename}</span>
                    )}
                  </li>
                ))}
              </ul>
              {missingRoles.length > 0 && (
                <p className="mt-3 inline-flex items-start gap-1.5 text-sm text-status-error">
                  <AlertCircle className="mt-0.5 size-4 flex-shrink-0" aria-hidden="true" />
                  {localize('com_docvalidator_missing_roles', {
                    roles: missingRoles.map((row) => row.label).join(', '),
                  })}
                </p>
              )}
              <div className="mt-4 flex flex-col items-start gap-2">
                <Button
                  type="button"
                  variant="submit"
                  size="sm"
                  disabled={!canStart}
                  onClick={startValidation}
                  data-testid="docvalidator-start-run"
                >
                  {createRunMutation.isLoading ? (
                    <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 className="mr-1.5 size-4" aria-hidden="true" />
                  )}
                  {localize('com_docvalidator_start_action')}
                </Button>
                {runError?.response?.data?.error && (
                  <p className="inline-flex items-center gap-1.5 text-sm text-status-error">
                    <AlertCircle className="size-4" aria-hidden="true" />
                    {runError.response.data.error}
                  </p>
                )}
              </div>
            </Panel>
          )}

          {/* Without documents the profile picker and start button are dead UI. */}
          {docIds.length > 0 && SHOW_PROFILE_PICKER && (
            <Panel>
              <SectionTitle>{localize('com_docvalidator_start')}</SectionTitle>
              <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <Label htmlFor="dv-profile">{localize('com_docvalidator_profile')}</Label>
                  <select
                    id="dv-profile"
                    className="h-9 w-full rounded-md border border-border-medium bg-surface-primary px-2 text-sm text-text-primary"
                    value={profileKey}
                    onChange={(event) => {
                      setRoles({});
                      setProfileKey(event.target.value);
                    }}
                  >
                    <option value="">{localize('com_docvalidator_profile_placeholder')}</option>
                    {profiles.map((profile) => (
                      <option key={profile.key} value={profile.key}>
                        {profile.name}
                        {profile.criteria_count != null ? ` · ${profile.criteria_count}` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {packageBlocked && (
                <p className="mt-2 inline-flex items-center gap-1.5 text-sm text-status-error">
                  <AlertCircle className="size-4 flex-shrink-0" aria-hidden="true" />
                  {localize('com_docvalidator_start_blocked_incomplete')}
                </p>
              )}
              <p className="mt-2 text-xs text-text-muted">
                {localize('com_docvalidator_start_hint')}
              </p>
            </Panel>
          )}

          {SHOW_CORRECTION_MODULE && readyDocs.length > 0 && (
            <CorrectionPanel userId={userId} llmMode="no_thinking" readyDocs={readyDocs} />
          )}

          {selectedProfile && (
            <Panel>
              <Accordion type="single" collapsible>
                <AccordionItem value="criteria" className="border-b-0">
                  <AccordionTrigger
                    className="text-sm font-semibold text-text-primary hover:no-underline"
                    data-testid="docvalidator-criteria-trigger"
                  >
                    <span className="flex items-center gap-2">
                      <ListChecks className="size-4 text-text-secondary" aria-hidden="true" />
                      {localize('com_docvalidator_criteria')}
                      <span className="text-xs font-normal text-text-muted">
                        {criteria.length || selectedProfile.criteria_count || 0}
                      </span>
                    </span>
                  </AccordionTrigger>
                  <AccordionContent>
                    {criteriaQuery.isFetching && criteria.length === 0 && (
                      <p className="py-2 text-sm text-text-secondary">
                        {localize('com_docvalidator_criteria_loading')}
                      </p>
                    )}
                    {!criteriaQuery.isFetching && criteria.length === 0 && (
                      <p className="py-2 text-sm text-text-secondary">
                        {localize('com_docvalidator_criteria_empty')}
                      </p>
                    )}
                    {criteria.length > 0 && (
                      <div className="flex flex-col gap-3">
                        {groupBySection(criteria, (criterion) => criterion.section).map(
                          (group, sectionIndex) => (
                            <div
                              key={group.section ?? 'no-section'}
                              className="flex flex-col gap-2"
                            >
                              <div className="text-sm font-semibold text-text-primary">
                                {sectionIndex + 1}{' '}
                                {group.section ?? localize('com_docvalidator_no_section')}
                              </div>
                              <ol className="flex flex-col gap-2">
                                {group.items.map((criterion, itemIndex) => (
                                  <li
                                    key={criterion.id}
                                    className="rounded-md border border-border-light bg-surface-primary px-3 py-2"
                                  >
                                    <div className="flex items-baseline gap-2">
                                      <span className="text-xs tabular-nums text-text-muted">
                                        {sectionIndex + 1}.{itemIndex + 1}
                                      </span>
                                      <span className="text-sm font-medium text-text-primary">
                                        {criterion.title}
                                      </span>
                                    </div>
                                    {criterion.description && (
                                      <p className="mt-1 pl-5 text-xs text-text-secondary">
                                        {criterion.description}
                                      </p>
                                    )}
                                  </li>
                                ))}
                              </ol>
                            </div>
                          ),
                        )}
                      </div>
                    )}
                  </AccordionContent>
                </AccordionItem>
              </Accordion>
            </Panel>
          )}

          {runId != null && (
            <RunPanel
              run={runQuery.data}
              webURL={webURL}
              criteriaCount={
                profiles.find((profile) => profile.name === runQuery.data?.profile_name)
                  ?.criteria_count
              }
              onNewRun={handleNewRun}
            />
          )}

          {runQuery.isError && (
            <Panel>
              <p className="text-sm text-status-error">
                {localize('com_docvalidator_status_error')}
              </p>
              <Button type="button" variant="outline" onClick={() => void runQuery.refetch()}>
                {localize('com_docvalidator_retry')}
              </Button>
              <Button type="button" variant="ghost" onClick={handleNewRun}>
                {localize('com_docvalidator_new_run')}
              </Button>
            </Panel>
          )}
          {runQuery.data && !runQuery.isError && (
            <QaPanel key={runQuery.data.id} runId={runQuery.data.id} userId={userId} />
          )}
        </div>
      </main>
    </div>
  );
}
