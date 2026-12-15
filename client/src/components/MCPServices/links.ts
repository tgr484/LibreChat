import type { MCPServiceView } from 'librechat-data-provider';

export function getChatPath(path: string | undefined): string {
  return path && /^\/c\/[\w-]+$/.test(path) ? path : '/c/new';
}

function getServiceLink(href: string, service: MCPServiceView): URL | undefined {
  const url = URL.canParse(href) ? new URL(href) : undefined;
  const base = new URL(service.url);
  if (
    !url ||
    url.origin !== base.origin ||
    url.protocol !== base.protocol ||
    url.username ||
    url.password ||
    !service.linkPaths?.some((path) => url.pathname === path || url.pathname.startsWith(path + '/'))
  ) {
    return;
  }
  return url;
}

export function getServiceRoute(
  href: string,
  services: Record<string, MCPServiceView>,
): string | undefined {
  for (const [id, service] of Object.entries(services)) {
    const url = getServiceLink(href, service);
    if (url) {
      return `/services/${id}#${encodeURIComponent(url.href)}`;
    }
  }
}

export function getServiceTarget(service: MCPServiceView, hash: string): URL | undefined {
  if (!hash) {
    return new URL(service.url);
  }
  try {
    return getServiceLink(decodeURIComponent(hash.slice(1)), service);
  } catch {
    return;
  }
}
