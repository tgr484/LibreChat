import { atomWithStorage } from 'jotai/utils';

/**
 * Feature-owned state of the `/docvalidator` view, lifted out of the component so
 * it survives navigation (e.g. the "ask in chat" hop to `/c/new` and back) and a
 * reload. Documents live server-side; only the ids, chosen roles, profile and the
 * last run id are remembered here.
 */
export const dvDocIdsAtom = atomWithStorage<number[]>('docvalidator.docIds', []);
export const dvRolesAtom = atomWithStorage<Record<number, string[]>>('docvalidator.roles.v2', {});
export const dvProfileKeyAtom = atomWithStorage<string>('docvalidator.profileKey', '');
export const dvRunIdAtom = atomWithStorage<number | null>('docvalidator.runId', null);
export const dvQaAtom = atomWithStorage<{
  runId: number | null;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
}>('docvalidator.qa.v1', { runId: null, messages: [] });
