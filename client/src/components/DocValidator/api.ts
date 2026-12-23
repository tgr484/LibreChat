import { request } from 'librechat-data-provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryKey, UseQueryOptions } from '@tanstack/react-query';
import type {
  DvAskAnswer,
  DvAskPayload,
  DvCorrectionCreatePayload,
  DvCorrectionItem,
  DvCorrectionReport,
  DvCorrectionRunDetail,
  DvCriteriaGroup,
  DvDocument,
  DvPackagePreview,
  DvProfile,
  DvRun,
  DvRunCreatePayload,
} from './types';
import { useAuthContext } from '~/hooks';

/**
 * The `/api/docvalidator` proxy. Kept local to the feature instead of the shared
 * `dataService` so this slice stays self-contained; `request` already attaches
 * the bearer token and unwraps JSON.
 */
const dv = {
  profiles: '/api/docvalidator/profiles',
  documents: '/api/docvalidator/documents',
  document: (id: number) => `/api/docvalidator/documents/${id}`,
  criteriaGroup: (id: number) => `/api/docvalidator/criteria-groups/${id}`,
  runs: '/api/docvalidator/validation-runs',
  run: (id: number) => `/api/docvalidator/validation-runs/${id}`,
  runCancel: (id: number) => `/api/docvalidator/validation-runs/${id}/cancel`,
  runAsk: (id: number) => `/api/docvalidator/validation-runs/${id}/ask`,
  packagePreview: '/api/docvalidator/validation-runs/package-preview',
  correctionRuns: '/api/docvalidator/correction-runs',
  correctionRun: (id: number) => `/api/docvalidator/correction-runs/${id}`,
  correctionRunCancel: (id: number) => `/api/docvalidator/correction-runs/${id}/cancel`,
  correctionRunReport: (id: number) => `/api/docvalidator/correction-runs/${id}/report`,
  correctionRunExport: (id: number, docId: number) =>
    `/api/docvalidator/correction-runs/${id}/documents/${docId}/export`,
  correctionItem: (id: number) => `/api/docvalidator/correction-items/${id}`,
};

const DvQueryKeys = {
  profiles: ['docvalidator', 'profiles'],
  document: (id: number) => ['docvalidator', 'document', id],
  criteriaGroup: (id: number) => ['docvalidator', 'criteria-group', id],
  run: (id: number) => ['docvalidator', 'run', id],
  correctionRun: (id: number) => ['docvalidator', 'correction-run', id],
  correctionReport: (id: number) => ['docvalidator', 'correction-report', id],
  packagePreview: (profileKey: string, docIds: number[]) => [
    'docvalidator',
    'package-preview',
    profileKey,
    ...[...docIds].sort((a, b) => a - b),
  ],
};

function useDvQueryKey(key: QueryKey): QueryKey {
  const { user } = useAuthContext();
  return [...key, user?.id];
}

export const isBusy = (status?: string): boolean =>
  status === 'pending' ||
  status === 'converting' ||
  status === 'running' ||
  status === 'cancelling';

/**
 * The gateway blips (503 rate-limit bursts) must not freeze the view: retry
 * transient failures a couple of times, but never hammer on 4xx — those mean
 * the request itself is wrong (auth, ownership, validation).
 */
const retryOnTransient = (failureCount: number, error: unknown): boolean => {
  const status = (error as { response?: { status?: number } })?.response?.status;
  if (status != null && status >= 400 && status < 500 && status !== 429) {
    return false;
  }
  return failureCount < 2;
};

/**
 * react-query v4 passes `(data, query)` to `refetchInterval`. A row stuck on a
 * transient failure must heal itself, not wait for a reload — but a permanent
 * 4xx (gone, forbidden) must stop polling, or a stale persisted id hammers the
 * proxy forever.
 */
const errorPollMs = (error: unknown): number | false => {
  const status = (error as { response?: { status?: number } })?.response?.status;
  return status != null && status >= 400 && status < 500 && status !== 429 ? false : 5000;
};

/** Validation profiles for the picker. */
export function useDvProfilesQuery(config?: UseQueryOptions<DvProfile[]>) {
  return useQuery<DvProfile[]>(
    useDvQueryKey(DvQueryKeys.profiles),
    () => request.get<{ profiles: DvProfile[] }>(dv.profiles).then((r) => r.profiles ?? []),
    { retry: retryOnTransient, staleTime: 60_000, ...config },
  );
}

/** Criteria of a profile's group, for the view's criteria browser. */
export function useDvCriteriaGroupQuery(
  groupId: number | undefined,
  config?: UseQueryOptions<DvCriteriaGroup>,
) {
  return useQuery<DvCriteriaGroup>(
    useDvQueryKey(DvQueryKeys.criteriaGroup(groupId ?? 0)),
    () => request.get<DvCriteriaGroup>(dv.criteriaGroup(groupId as number)),
    {
      enabled: groupId != null && groupId > 0,
      retry: retryOnTransient,
      staleTime: 300_000,
      ...config,
    },
  );
}

/** Uploads one file through the proxy; the service starts conversion itself. */
export function useUploadDvDocumentMutation() {
  return useMutation<DvDocument, unknown, File>((file) => {
    const form = new FormData();
    form.append('file', file);
    return request.postMultiPart(dv.documents, form);
  });
}

/** Conversion status of one document; polls while the service is still working. */
export function useDvDocumentQuery(id: number, config?: UseQueryOptions<DvDocument>) {
  return useQuery<DvDocument>(
    useDvQueryKey(DvQueryKeys.document(id)),
    () => request.get<DvDocument>(dv.document(id)),
    {
      enabled: id > 0,
      retry: retryOnTransient,
      refetchInterval: (data, query) => {
        if (query.state.error) {
          return errorPollMs(query.state.error);
        }
        return isBusy(data?.conversion_status) ? 4000 : false;
      },
      ...config,
    },
  );
}

/** Package preview: auto-detected roles and required-role coverage; polls while converting. */
export function useDvPackagePreviewQuery(profileKey: string, docIds: number[]) {
  return useQuery<DvPackagePreview>(
    useDvQueryKey(DvQueryKeys.packagePreview(profileKey, docIds)),
    () =>
      request.post(dv.packagePreview, {
        profile_key: profileKey,
        document_ids: docIds,
      }) as Promise<DvPackagePreview>,
    {
      enabled: !!profileKey && docIds.length > 0,
      retry: retryOnTransient,
      refetchInterval: (data, query) => {
        if (query.state.error) {
          return errorPollMs(query.state.error);
        }
        return data?.documents.some((doc) => isBusy(doc.conversion_status)) ? 4000 : false;
      },
    },
  );
}

/** Starts a validation run; returns the freshly created run (`id`, `status`). */
export function useCreateDvRunMutation() {
  return useMutation<DvRun, unknown, DvRunCreatePayload>((payload) =>
    request.post(dv.runs, payload),
  );
}

/** Requests cancellation of a live run; the answer is the run in 'cancelling'. */
export function useCancelDvRunMutation() {
  const queryClient = useQueryClient();
  const { user } = useAuthContext();
  return useMutation<DvRun, unknown, number>(
    (id) => request.post(dv.runCancel(id), {}) as Promise<DvRun>,
    {
      onSuccess: (_run, id) => {
        void queryClient.invalidateQueries([...DvQueryKeys.run(id), user?.id]);
      },
    },
  );
}

/** Asks the model a question about a run, with the current Q&A branch as history. */
export function useAskDvRunMutation() {
  return useMutation<DvAskAnswer, unknown, { runId: number; payload: DvAskPayload }>(
    ({ runId, payload }) => request.post(dv.runAsk(runId), payload) as Promise<DvAskAnswer>,
  );
}

/** Polls a run until it settles; the report rides on the same response. */
export function useDvRunQuery(id: number, config?: UseQueryOptions<DvRun>) {
  return useQuery<DvRun>(useDvQueryKey(DvQueryKeys.run(id)), () => request.get<DvRun>(dv.run(id)), {
    enabled: id > 0,
    retry: retryOnTransient,
    refetchInterval: (data, query) => {
      if (query.state.error) {
        return errorPollMs(query.state.error);
      }
      return isBusy(data?.status) ? 5000 : false;
    },
    ...config,
  });
}

/** Starts a correction run; returns the freshly created run (`id`, `status`). */
export function useCreateDvCorrectionMutation() {
  return useMutation<DvCorrectionRunDetail, unknown, DvCorrectionCreatePayload>((payload) =>
    request.post(dv.correctionRuns, payload),
  );
}

/** Polls a correction run until it settles; progress and items ride on it. */
export function useDvCorrectionRunQuery(
  id: number,
  config?: UseQueryOptions<DvCorrectionRunDetail>,
) {
  return useQuery<DvCorrectionRunDetail>(
    useDvQueryKey(DvQueryKeys.correctionRun(id)),
    () => request.get<DvCorrectionRunDetail>(dv.correctionRun(id)),
    {
      enabled: id > 0,
      retry: retryOnTransient,
      refetchInterval: (data, query) => {
        if (query.state.error) {
          return errorPollMs(query.state.error);
        }
        return isBusy(data?.status) ? 5000 : false;
      },
      ...config,
    },
  );
}

/** Requests cancellation of a live correction run. */
export function useCancelDvCorrectionMutation() {
  const queryClient = useQueryClient();
  const { user } = useAuthContext();
  return useMutation<DvCorrectionRunDetail, unknown, number>(
    (id) => request.post(dv.correctionRunCancel(id), {}) as Promise<DvCorrectionRunDetail>,
    {
      onSuccess: (_run, id) => {
        void queryClient.invalidateQueries([...DvQueryKeys.correctionRun(id), user?.id]);
      },
    },
  );
}

/** Accepts/rejects one suggestion; refreshes the run so the card reflects the new state. */
export function usePatchDvCorrectionItemMutation() {
  const queryClient = useQueryClient();
  const { user } = useAuthContext();
  return useMutation<
    DvCorrectionItem,
    unknown,
    { runId: number; itemId: number; state: 'accepted' | 'rejected' }
  >(
    ({ itemId, state }) =>
      request.patch(dv.correctionItem(itemId), { state }) as Promise<DvCorrectionItem>,
    {
      onSuccess: (_item, { runId }) => {
        void queryClient.invalidateQueries([...DvQueryKeys.correctionRun(runId), user?.id]);
      },
    },
  );
}

/** The markdown summary, fetched only once the run has completed. */
export function useDvCorrectionReportQuery(id: number, completed: boolean) {
  return useQuery<DvCorrectionReport>(
    useDvQueryKey(DvQueryKeys.correctionReport(id)),
    () => request.get<DvCorrectionReport>(dv.correctionRunReport(id)),
    {
      enabled: id > 0 && completed,
      retry: retryOnTransient,
      staleTime: Infinity,
    },
  );
}

export interface DvCorrectionExport {
  blob: Blob;
  /** Suggested name from Content-Disposition; undefined when the header is absent. */
  filename?: string;
  /** Fixes whose text was not found in the original (X-Corrections-Skipped). */
  skipped: number;
}

/** Picks `filename*=UTF-8''…` first (RFC 5987, percent-encoded), then plain `filename="…"`. */
function parseExportFilename(header: string | null): string | undefined {
  if (!header) {
    return undefined;
  }
  const extended = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (extended?.[1]) {
    try {
      return decodeURIComponent(extended[1].trim().replace(/^"|"$/g, ''));
    } catch {
      /* malformed percent-encoding: fall through to the plain form */
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header);
  return plain?.[1]?.trim();
}

/**
 * Downloads the fixed file (.docx for docx originals, Markdown otherwise) through
 * the authenticated fetch (the bearer token and refresh are handled by `request`),
 * returning the blob plus the server-suggested filename and skip count.
 */
export async function fetchDvCorrectionExportBlob(
  runId: number,
  documentId: number,
): Promise<DvCorrectionExport> {
  const response = await request.authenticatedFetch(dv.correctionRunExport(runId, documentId));
  if (!response.ok) {
    throw new Error(`export failed with status ${response.status}`);
  }
  const blob = await response.blob();
  const skippedHeader = response.headers.get('X-Corrections-Skipped');
  const skipped = skippedHeader != null ? Number.parseInt(skippedHeader, 10) : 0;
  return {
    blob,
    filename: parseExportFilename(response.headers.get('Content-Disposition')),
    skipped: Number.isFinite(skipped) ? skipped : 0,
  };
}
