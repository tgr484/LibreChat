import { useCallback, useEffect, useRef } from 'react';
import { CheckCircle2, Clock, X } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@librechat/client';
import type { DvCorrectionItem } from './types';
import type { TranslationKeys } from '~/hooks';
import MarkdownLite from '~/components/Chat/Messages/Content/MarkdownLite';
import { useLocalize } from '~/hooks';

const CATEGORY_KEYS: Record<string, TranslationKeys> = {
  spelling: 'com_docvalidator_corr_cat_spelling',
  punctuation: 'com_docvalidator_corr_cat_punctuation',
  logic: 'com_docvalidator_corr_cat_logic',
};

const HIGHLIGHT_CLASS = 'bg-surface-secondary';
const HIGHLIGHT_MS = 1600;

/**
 * Report viewer: the service's markdown (one GFM table, rows in `items` order —
 * `correction_service.py` builds both from the same array) rendered on the right,
 * a bookmark rail built from `items` on the left. Clicking a bookmark scrolls to
 * `tbody tr:nth-of-type(index + 1)` and flashes the row; a null guard covers any
 * future report format change.
 */
export default function CorrectionReportDialog({
  open,
  onOpenChange,
  reportMarkdown,
  items,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reportMarkdown: string;
  items: DvCorrectionItem[];
}) {
  const localize = useLocalize();
  const contentRef = useRef<HTMLDivElement>(null);
  const highlightedRef = useRef<HTMLElement | null>(null);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      window.clearTimeout(timerRef.current);
      highlightedRef.current?.classList.remove(HIGHLIGHT_CLASS);
      highlightedRef.current = null;
    },
    [],
  );

  const jumpToRow = useCallback((index: number) => {
    const root = contentRef.current;
    if (!root) {
      return;
    }
    const row = root.querySelector<HTMLElement>(`tbody tr:nth-of-type(${index + 1})`);
    if (!row) {
      return;
    }
    window.clearTimeout(timerRef.current);
    if (highlightedRef.current && highlightedRef.current !== row) {
      highlightedRef.current.classList.remove(HIGHLIGHT_CLASS);
    }
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    row.classList.add(HIGHLIGHT_CLASS);
    highlightedRef.current = row;
    timerRef.current = window.setTimeout(() => {
      row.classList.remove(HIGHLIGHT_CLASS);
      if (highlightedRef.current === row) {
        highlightedRef.current = null;
      }
    }, HIGHLIGHT_MS);
  }, []);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[85vh] w-[95vw] max-w-5xl grid-rows-[auto_minmax(0,1fr)] overflow-hidden"
        data-testid="docvalidator-corr-report-dialog"
      >
        <DialogHeader>
          <DialogTitle>{localize('com_docvalidator_corr_report_title')}</DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 gap-4 px-6">
          <nav
            className="hidden w-60 flex-shrink-0 flex-col gap-1 overflow-y-auto border-r border-border-light pr-2 sm:flex"
            aria-label={localize('com_docvalidator_corr_report_title')}
          >
            {items.map((item, index) => {
              const categoryKey = CATEGORY_KEYS[item.category];
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => jumpToRow(index)}
                  className="flex flex-col gap-0.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-surface-secondary"
                  data-testid={`docvalidator-corr-report-bookmark-${item.id}`}
                >
                  <span className="flex items-center gap-1.5">
                    <span className="tabular-nums text-text-muted">
                      №{item.unit_no > 0 ? item.unit_no : index + 1}
                    </span>
                    <span className="min-w-0 truncate text-text-secondary">
                      {categoryKey ? localize(categoryKey) : item.category}
                    </span>
                    {item.state === 'accepted' ? (
                      <CheckCircle2
                        className="ml-auto size-3.5 flex-shrink-0 text-status-success"
                        aria-hidden="true"
                      />
                    ) : item.state === 'rejected' ? (
                      <X
                        className="ml-auto size-3.5 flex-shrink-0 text-status-error"
                        aria-hidden="true"
                      />
                    ) : (
                      <Clock
                        className="ml-auto size-3.5 flex-shrink-0 text-text-muted"
                        aria-hidden="true"
                      />
                    )}
                  </span>
                  <span className="truncate text-text-muted">{item.before.slice(0, 40)}</span>
                </button>
              );
            })}
          </nav>
          <div
            ref={contentRef}
            className="markdown prose dark:prose-invert light min-h-0 flex-1 overflow-y-auto break-words pr-1 text-sm"
          >
            <MarkdownLite content={reportMarkdown} codeExecution={false} />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
