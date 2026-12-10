import { useMutation, useQuery } from '@tanstack/react-query';
import { request } from '@librechat/data-provider';
import type { UseQueryOptions } from '@tanstack/react-query';
import type { DvDocument, DvProfile, DvRun, DvRunCreatePayload } from './types';

/**
 * The `/api/docvalidator` proxy. Kept local to the feature instead of the shared
 * `dataService` so this slice stays self-contained; `request` already attaches
 * the bearer token and unwraps JSON.
 */
const dv = {
  profiles: '/api/docvalidator/profiles',
  documents: '/api/docvalidator/documents',
  document: (id: number) => `/api/docvalidator/documents/${id}`,
  runs: '/api/docvalidator/validation-runs',
  run: (id: number) => `/api/docvalidator/validation-runs/${id}`,
};

export const DvQueryKeys = {
  profiles: ['docvalidator', 'profiles'],
  document: (id: number) => ['docvalidator', 'document', id],
  run: (id: number) => ['docvalidator', 'run', id],
};

const isBusy = (status?: string): boolean =>
  status === 'pending' || status === 'converting' || status === 'running';

/** Validation profiles for the picker. */
export function useDvProfilesQuery(config?: UseQueryOptions<DvProfile[]>) {
  return useQuery<DvProfile[]>(DvQueryKeys.profiles, () =>
    request.get(dv.profiles).then((r) => r.data),
    { retry: false, staleTime: 60_000, ...config },
  );
}

/** Uploads one file through the proxy; the service starts conversion itself. */
export function useUploadDvDocumentMutation() {
  return useMutation<DvDocument, unknown, File>((file) => {
    const form = new FormData();
    form.append('file', file);
    return request
      .post(dv.documents, form, { headers: { 'Content-Type': 'multipart/form-data' } })
      .then((r) => r.data);
  });
}

/** Conversion status of one document; polls while the service is still working. */
export function useDvDocumentQuery(id: number, config?: UseQueryOptions<DvDocument>) {
  return useQuery<DvDocument>(
    DvQueryKeys.document(id),
    () => request.get(dv.document(id)).then((r) => r.data),
    {
      enabled: id > 0,
      retry: false,
      refetchInterval: (data?: DvDocument) => (isBusy(data?.conversion_status) ? 4000 : false),
      ...config,
    },
  );
}

/** Starts a validation run; returns the freshly created run (`id`, `status`). */
export function useCreateDvRunMutation() {
  return useMutation<DvRun, unknown, DvRunCreatePayload>((payload) =>
    request.post(dv.runs, payload).then((r) => r.data),
  );
}

/** Polls a run until it settles; the report rides on the same response. */
export function useDvRunQuery(id: number, config?: UseQueryOptions<DvRun>) {
  return useQuery<DvRun>(DvQueryKeys.run(id), () => request.get(dv.run(id)).then((r) => r.data), {
    enabled: id > 0,
    retry: false,
    refetchInterval: (data?: DvRun) => (isBusy(data?.status) ? 5000 : false),
    ...config,
  });
}
