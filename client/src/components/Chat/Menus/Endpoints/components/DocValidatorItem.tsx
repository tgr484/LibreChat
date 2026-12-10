import { FileCheck2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { LocalizeFunction } from '~/common';
import { CustomMenuItem as MenuItem } from '../CustomMenu';
import { useGetStartupConfig } from '~/data-provider';
import { cn } from '~/utils';

const docValidatorSearchAliases = [
  'docvalidator',
  'doc validator',
  'валидация',
  'проверка документов',
];

export function docValidatorSearchMatches(
  searchValue: string,
  localize: LocalizeFunction,
): boolean {
  const searchTerm = searchValue.trim().toLowerCase();
  if (!searchTerm) {
    return true;
  }

  return [localize('com_docvalidator_navigation'), ...docValidatorSearchAliases].some((label) =>
    label.toLowerCase().includes(searchTerm),
  );
}

export default function DocValidatorItem({
  className,
  label,
  posInSet,
  setSize,
}: {
  className?: string;
  label: string;
  /** Set when the sibling model list is virtualized; see `VirtualizedModelList`. */
  posInSet?: number;
  setSize?: number;
}) {
  const navigate = useNavigate();
  const { data: startupConfig } = useGetStartupConfig();

  if (startupConfig?.docvalidatorEnabled !== true) {
    return null;
  }

  return (
    <MenuItem
      onClick={() => navigate('/docvalidator')}
      aria-label={label}
      aria-posinset={posInSet}
      aria-setsize={setSize}
      data-testid="model-selector-docvalidator-item"
      className={cn(
        'flex w-full cursor-pointer items-center justify-between rounded-lg px-2 text-sm',
        className,
      )}
    >
      <div className="flex w-full min-w-0 items-center gap-2 px-1 py-1">
        <div className="flex h-5 w-5 shrink-0 items-center justify-center">
          <FileCheck2 className="h-5 w-5 text-text-primary" aria-hidden="true" />
        </div>
        <span className="truncate text-left">{label}</span>
      </div>
    </MenuItem>
  );
}
