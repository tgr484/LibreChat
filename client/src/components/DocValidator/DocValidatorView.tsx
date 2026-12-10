import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { useSetRecoilState } from 'recoil';
import { useAtom, useSetAtom } from 'jotai';
import { Constants } from 'librechat-data-provider';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  FileText,
  ListChecks,
  Loader2,
  MessageSquare,
  Upload,
} from 'lucide-react';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Button,
  Label,
  Progress,
  Spinner,
} from '@librechat/client';
import type { DvProfile, DvProfileRole, DvRun } from './types';
import {
  useCreateDvRunMutation,
  useDvCriteriaGroupQuery,
  useDvDocumentQuery,
  useDvProfilesQuery,
  useDvRunQuery,
  useUploadDvDocumentMutation,
} from './api';
import { dvDocIdsAtom, dvProfileKeyAtom, dvRolesAtom, dvRunIdAtom } from './state';
import { useGetStartupConfig } from '~/data-provider';
import { useDocumentTitle, useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import { mcpValuesAtomFamily } from '~/store';
import store from '~/store';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import { cn } from '~/utils';

const ACCEPTED = '.pdf,.docx,.xlsx,.pptx';

const STATUS_KEYS: Record<string, TranslationKeys> = {
  pending: 'com_docvalidator_status_pending',
  converting: 'com_docvalidator_status_converting',
  done: 'com_docvalidator_status_done',
  error: 'com_docvalidator_status_error',
  running: 'com_docvalidator_status_running',
  failed: 'com_docvalidator_status_failed',
};

function Panel({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <section
      className={cn('min-w-0 rounded-lg border border-border-light bg-surface-primary p-5', className)}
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
  const tone =
    status === 'done'
      ? 'text-status-success'
      : status === 'error' || status === 'failed'
        ? 'text-status-error'
        : 'text-text-secondary';
  return <span className={cn('inline-flex items-center gap-1 text-sm', tone)}>{label}</span>;
}

function DocRow({
  id,
  roles,
  role,
  onRole,
}: {
  id: number;
  roles: DvProfileRole[];
  role: string;
  onRole: (id: number, role: string) => void;
}) {
  const localize = useLocalize();
  const { data, isLoading, isError } = useDvDocumentQuery(id);
  const status = data?.conversion_status ?? 'pending';
  const ready = status === 'done';

  return (
    <div className="flex flex-col gap-2 border-b border-border-light py-3 last:border-b-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-2">
        <FileText className="size-4 flex-shrink-0 text-text-secondary" aria-hidden="true" />
        <div className="min-w-0">
          <div className="truncate text-sm text-text-primary">
            {data?.original_filename ?? localize('com_docvalidator_loading')}
          </div>
          <div className="flex items-center gap-2 text-xs text-text-secondary">
            {isLoading ? (
              <Spinner className="size-3" />
            ) : isError ? (
              <span className="text-status-error">{localize('com_docvalidator_status_error')}</span>
            ) : (
              <StatusBadge status={status} />
            )}
            {ready && data?.page_count != null && (
              <span>
                {data.page_count} {localize('com_docvalidator_pages')}
              </span>
            )}
          </div>
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm text-text-secondary">
        <span className="whitespace-nowrap">{localize('com_docvalidator_role')}</span>
        <select
          className="h-9 w-full rounded-md border border-border-medium bg-surface-primary px-2 text-sm text-text-primary disabled:opacity-50 sm:w-44"
          value={role}
          disabled={!ready}
          onChange={(event) => onRole(id, event.target.value)}
        >
          <option value="">{localize('com_docvalidator_role_auto')}</option>
          {roles.map((item) => (
            <option key={item.key} value={item.key}>
              {item.label || item.key}
              {item.required ? ' *' : ''}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function RunPanel({
  run,
  webURL,
  criteriaCount,
}: {
  run: DvRun | undefined;
  webURL?: string;
  criteriaCount?: number;
}) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const setPendingText = useSetRecoilState(store.pendingComposerTextByConvoId(Constants.NEW_CONVO));
  const setMcpValues = useSetAtom(mcpValuesAtomFamily(Constants.NEW_CONVO));

  const askInChat = useCallback(() => {
    if (!run) {
      return;
    }
    setMcpValues(['docvalidator']);
    setPendingText(localize('com_docvalidator_ask_prompt', { runId: run.id }));
    navigate('/c/new');
  }, [localize, navigate, run, setMcpValues, setPendingText]);

  if (!run) {
    return null;
  }
  const finished = run.status === 'done' || run.status === 'failed';
  const results = run.results ?? [];
  const completed = results.length;
  const percent =
    criteriaCount && criteriaCount > 0
      ? Math.min(100, Math.round((completed / criteriaCount) * 100))
      : finished
        ? 100
        : 0;
  return (
    <Panel>
      <div className="mb-3 flex items-center justify-between gap-3">
        <SectionTitle>
          {localize('com_docvalidator_run')} #{run.id}
        </SectionTitle>
        <div className="flex items-center gap-3">
          {!finished && <Spinner className="size-4 text-text-secondary" />}
          <StatusBadge status={run.status} />
          {webURL && (
            <a
              className="inline-flex items-center gap-1 text-sm text-text-link hover:underline"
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
        </div>
      </div>
      {!finished && (
        <div className="mb-4 flex flex-col gap-1.5" data-testid="docvalidator-progress">
          <div className="flex items-center justify-between text-xs text-text-secondary">
            <span>{localize('com_docvalidator_run_progress')}</span>
            {criteriaCount != null && criteriaCount > 0 ? (
              <span>
                {completed} / {criteriaCount}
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
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-left text-sm">
            <thead className="border-b border-border-medium text-xs text-text-secondary">
              <tr>
                <th className="px-2 py-2 font-medium">{localize('com_docvalidator_criterion')}</th>
                <th className="w-40 px-2 py-2 font-medium">{localize('com_docvalidator_result')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-light">
              {results.map((entry) => {
                const bad = /fail|error|reject|несоотв|наруш/i.test(entry.status);
                const ok = /pass|ok|соотв|принят/i.test(entry.status);
                return (
                  <tr key={entry.criterion_id}>
                    <td className="px-2 py-3 text-text-primary">
                      {entry.criterion_title ?? `#${entry.criterion_id}`}
                    </td>
                    <td
                      className={cn(
                        'px-2 py-3',
                        bad ? 'text-status-error' : ok ? 'text-status-success' : 'text-text-secondary',
                      )}
                    >
                      {entry.status}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

export default function DocValidatorView() {
  const localize = useLocalize();
  const { data: startupConfig, isLoading: configLoading } = useGetStartupConfig();
  const enabled = startupConfig?.docvalidatorEnabled === true;
  const webURL = startupConfig?.docvalidatorWebURL;

  const [docIds, setDocIds] = useAtom(dvDocIdsAtom);
  const [roles, setRoles] = useAtom(dvRolesAtom);
  const [profileKey, setProfileKey] = useAtom(dvProfileKeyAtom);
  const [runId, setRunId] = useAtom(dvRunIdAtom);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const profilesQuery = useDvProfilesQuery({ enabled });
  const uploadMutation = useUploadDvDocumentMutation();
  const createRunMutation = useCreateDvRunMutation();
  const runQuery = useDvRunQuery(runId ?? 0, { enabled: runId != null });

  useDocumentTitle(`${localize('com_docvalidator_title')} | LibreChat`);

  const profiles = profilesQuery.data ?? [];
  const selectedProfile = useMemo<DvProfile | undefined>(
    () => profiles.find((profile) => profile.key === profileKey),
    [profileKey, profiles],
  );
  const criteriaQuery = useDvCriteriaGroupQuery(selectedProfile?.group_id);
  const criteria = criteriaQuery.data?.criteria ?? [];

  const handleFiles = useCallback(
    (files: FileList | null) => {
      if (!files || files.length === 0) {
        return;
      }
      Array.from(files).forEach((file) => {
        uploadMutation.mutate(file, {
          onSuccess: (doc) => setDocIds((prev) => (prev.includes(doc.id) ? prev : [...prev, doc.id])),
        });
      });
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    },
    [uploadMutation],
  );

  const handleRole = useCallback((id: number, role: string) => {
    setRoles((prev) => ({ ...prev, [id]: role }));
  }, []);

  const startValidation = useCallback(() => {
    if (!profileKey || docIds.length === 0) {
      return;
    }
    const documents = docIds.map((id) => ({
      document_id: id,
      role_key: roles[id] ? roles[id] : null,
    }));
    createRunMutation.mutate(
      { profile_key: profileKey, documents },
      { onSuccess: (run) => setRunId(run.id) },
    );
  }, [createRunMutation, docIds, profileKey, roles]);

  const uploadError = uploadMutation.error as { response?: { data?: { error?: string } } } | null;
  const runError = createRunMutation.error as { response?: { data?: { error?: string } } } | null;
  const canStart = !!profileKey && docIds.length > 0 && !createRunMutation.isLoading;

  useEffect(() => {
    if (profiles.length === 1 && !profileKey) {
      setProfileKey(profiles[0].key);
    }
  }, [profileKey, profiles]);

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
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-6 md:px-8">
          <p className="text-sm text-text-secondary">{localize('com_docvalidator_intro')}</p>

          <Panel>
            <SectionTitle>{localize('com_docvalidator_documents')}</SectionTitle>
            <input
              ref={fileInputRef}
              type="file"
              accept={ACCEPTED}
              multiple
              className="hidden"
              onChange={(event) => handleFiles(event.target.files)}
            />
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={uploadMutation.isLoading}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploadMutation.isLoading ? (
                  <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Upload className="mr-1.5 size-4" aria-hidden="true" />
                )}
                {localize('com_docvalidator_upload')}
              </Button>
              <span className="text-xs text-text-muted">{localize('com_docvalidator_upload_hint')}</span>
            </div>
            {uploadError?.response?.data?.error && (
              <p className="mt-2 inline-flex items-center gap-1.5 text-sm text-status-error">
                <AlertCircle className="size-4" aria-hidden="true" />
                {uploadError.response.data.error}
              </p>
            )}
            <div className="mt-3">
              {docIds.length === 0 ? (
                <p className="py-4 text-sm text-text-secondary">
                  {localize('com_docvalidator_no_documents')}
                </p>
              ) : (
                docIds.map((id) => (
                  <DocRow
                    key={id}
                    id={id}
                    roles={selectedProfile?.roles ?? []}
                    role={roles[id] ?? ''}
                    onRole={handleRole}
                  />
                ))
              )}
            </div>
          </Panel>

          <Panel>
            <SectionTitle>{localize('com_docvalidator_start')}</SectionTitle>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Label htmlFor="dv-profile">{localize('com_docvalidator_profile')}</Label>
                <select
                  id="dv-profile"
                  className="h-9 w-full rounded-md border border-border-medium bg-surface-primary px-2 text-sm text-text-primary"
                  value={profileKey}
                  onChange={(event) => setProfileKey(event.target.value)}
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
              <Button
                type="button"
                variant="submit"
                size="sm"
                disabled={!canStart}
                onClick={startValidation}
              >
                {createRunMutation.isLoading ? (
                  <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="mr-1.5 size-4" aria-hidden="true" />
                )}
                {localize('com_docvalidator_start_action')}
              </Button>
            </div>
            {runError?.response?.data?.error && (
              <p className="mt-2 inline-flex items-center gap-1.5 text-sm text-status-error">
                <AlertCircle className="size-4" aria-hidden="true" />
                {runError.response.data.error}
              </p>
            )}
            <p className="mt-2 text-xs text-text-muted">{localize('com_docvalidator_start_hint')}</p>
          </Panel>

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
                    {criteriaQuery.isLoading ? (
                      <p className="py-2 text-sm text-text-secondary">
                        {localize('com_docvalidator_criteria_loading')}
                      </p>
                    ) : criteria.length === 0 ? (
                      <p className="py-2 text-sm text-text-secondary">
                        {localize('com_docvalidator_criteria_empty')}
                      </p>
                    ) : (
                      <ol className="flex flex-col gap-2">
                        {criteria.map((criterion, index) => (
                          <li
                            key={criterion.id}
                            className="rounded-md border border-border-light bg-surface-primary px-3 py-2"
                          >
                            <div className="flex items-baseline gap-2">
                              <span className="text-xs tabular-nums text-text-muted">{index + 1}</span>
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
              criteriaCount={selectedProfile?.criteria_count}
            />
          )}
        </div>
      </main>
    </div>
  );
}
