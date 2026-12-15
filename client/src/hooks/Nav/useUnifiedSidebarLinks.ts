import { useMemo } from 'react';
import { useRecoilValue } from 'recoil';
import { useLocation, useNavigate } from 'react-router-dom';
import { BarChart3, Boxes, FileCheck2, MessagesSquare } from 'lucide-react';
import { useUserKeyQuery } from 'librechat-data-provider/react-query';
import { getConfigDefaults, getEndpointField } from 'librechat-data-provider';
import type { TEndpointsConfig } from 'librechat-data-provider';
import type { NavLink } from '~/common';
import { useGetEndpointsQuery, useGetStartupConfig, useInsightsAccessQuery } from '~/data-provider';
import ConversationsSection from '~/components/UnifiedSidebar/ConversationsSection';
import { getChatPath } from '~/components/MCPServices/links';
import useSideNavLinks from '~/hooks/Nav/useSideNavLinks';
import { useAuthContext } from '~/hooks';
import store from '~/store';

const defaultInterface = getConfigDefaults().interface;

export default function useUnifiedSidebarLinks() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuthContext();
  /** Selector instead of the full conversation atom: the links only depend on
   * the endpoint, so parameter edits and other conversation writes stay out. */
  const endpoint = useRecoilValue(store.conversationEndpointByIndex(0)) ?? undefined;
  const { data: startupConfig } = useGetStartupConfig();
  const { data: endpointsConfig = {} as TEndpointsConfig } = useGetEndpointsQuery();

  const interfaceConfig = useMemo(
    () => startupConfig?.interface ?? defaultInterface,
    [startupConfig],
  );
  const hasServiceViews = Object.keys(interfaceConfig.mcpServiceViews ?? {}).length > 0;
  const insightsFeatureEnabled = startupConfig?.insightsEnabled === true;
  const docvalidatorEnabled = startupConfig?.docvalidatorEnabled === true;
  const isInsightsRoute = location.pathname.startsWith('/insights');
  const { data: insightsAccess, isLoading: isInsightsAccessLoading } = useInsightsAccessQuery(
    user?.id,
    {
      enabled: !!user && insightsFeatureEnabled && !isInsightsRoute,
    },
  );

  const endpointType = useMemo(
    () => getEndpointField(endpointsConfig, endpoint, 'type'),
    [endpoint, endpointsConfig],
  );

  const userProvidesKey = useMemo(
    () => !!(endpointsConfig?.[endpoint ?? '']?.userProvide ?? false),
    [endpointsConfig, endpoint],
  );

  const { data: keyExpiry = { expiresAt: undefined } } = useUserKeyQuery(endpoint ?? '');

  const keyProvided = useMemo(
    () => (userProvidesKey ? !!(keyExpiry.expiresAt ?? '') : true),
    [keyExpiry.expiresAt, userProvidesKey],
  );

  const sideNavLinks = useSideNavLinks({
    keyProvided,
    endpoint,
    endpointType,
    interfaceConfig,
    endpointsConfig,
    includeHidePanel: false,
  });

  const links = useMemo(() => {
    const conversationLink: NavLink = {
      title: 'com_ui_chat_history',
      label: '',
      icon: MessagesSquare,
      id: 'conversations',
      Component: ConversationsSection,
    };

    const navigationLinks = [...sideNavLinks];
    const insertAfter = (link: NavLink, anchorId: string) => {
      const idx = navigationLinks.findIndex((item) => item.id === anchorId);
      navigationLinks.splice(idx >= 0 ? idx + 1 : navigationLinks.length, 0, link);
    };

    if (hasServiceViews) {
      navigationLinks.push({
        id: 'services',
        title: 'com_ui_mcp_service_views',
        icon: Boxes,
        onClick: () =>
          navigate('/services', {
            state: { chatPath: getChatPath(location.pathname) },
          }),
      });
    }

    const insightsVisible =
      insightsFeatureEnabled &&
      (isInsightsRoute || isInsightsAccessLoading || insightsAccess?.access === true);

    if (insightsVisible) {
      insertAfter(
        {
          title: 'com_insights_navigation',
          label: '',
          icon: BarChart3,
          id: 'insights',
          disabled: !isInsightsRoute && isInsightsAccessLoading,
          onClick: () => {
            if (!location.pathname.startsWith('/insights')) {
              navigate('/insights');
            }
          },
        },
        'mcp-builder',
      );
    }

    if (docvalidatorEnabled) {
      insertAfter(
        {
          title: 'com_docvalidator_navigation',
          label: '',
          icon: FileCheck2,
          id: 'docvalidator',
          onClick: () => {
            if (!location.pathname.startsWith('/docvalidator')) {
              navigate('/docvalidator');
            }
          },
        },
        insightsVisible ? 'insights' : 'mcp-builder',
      );
    }

    return [conversationLink, ...navigationLinks];
  }, [
    docvalidatorEnabled,
    hasServiceViews,
    insightsAccess?.access,
    insightsFeatureEnabled,
    isInsightsAccessLoading,
    isInsightsRoute,
    location.pathname,
    navigate,
    sideNavLinks,
  ]);

  return links;
}
