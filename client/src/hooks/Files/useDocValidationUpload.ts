import { useAtomValue } from 'jotai';
import { Constants } from 'librechat-data-provider';
import { mcpValuesAtomFamily } from '~/store';

export default function useDocValidationUpload(
  conversationId: string | null | undefined,
  chatUploadEnabled?: boolean,
): boolean {
  const servers = useAtomValue(mcpValuesAtomFamily(conversationId ?? Constants.NEW_CONVO));
  return chatUploadEnabled === true && servers.includes('docvalidator');
}
