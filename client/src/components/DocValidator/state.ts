import { atom } from 'jotai';
import { atomFamily, atomWithStorage } from 'jotai/utils';
import type { DvAskTurn } from './types';

export const dvStateFamily = atomFamily((userId: string) => {
  const key = `docvalidator.${userId}`;
  return atom({
    docIds: atomWithStorage<number[]>(`${key}.docIds`, [], undefined, { getOnInit: true }),
    roles: atomWithStorage<Record<number, string[]>>(`${key}.roles`, {}, undefined, {
      getOnInit: true,
    }),
    profileKey: atomWithStorage<string>(`${key}.profileKey`, '', undefined, { getOnInit: true }),
    llmMode: atomWithStorage<'reasoning' | 'no_thinking'>(
      `${key}.llmMode`,
      'reasoning',
      undefined,
      { getOnInit: true },
    ),
    runId: atomWithStorage<number | null>(`${key}.runId`, null, undefined, { getOnInit: true }),
    corrRunId: atomWithStorage<number | null>(`${key}.corrRunId`, null, undefined, {
      getOnInit: true,
    }),
    qa: atom<{ runId: number | null; messages: DvAskTurn[] }>({ runId: null, messages: [] }),
  });
});
