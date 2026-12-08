import { logger } from '@librechat/data-schemas';
import type { TDocvalidatorConfig } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import type { DocvalidatorRuntimeConfig } from './types';

const warnedMessages = new Set<string>();

/** Config resolves per call; an unchanged misconfiguration must not spam the log. */
function warnOnce(message: string): undefined {
  if (!warnedMessages.has(message)) {
    warnedMessages.add(message);
    logger.warn(`[docvalidator] integration disabled: ${message}`);
  }
  return undefined;
}

/** Test seam. */
export function resetDocvalidatorConfigCache(): void {
  warnedMessages.clear();
}

function resolveBaseURL(config: TDocvalidatorConfig): string | undefined {
  const raw = (config.baseURL ?? process.env.DOCVALIDATOR_BASE_URL ?? '').trim();
  if (!raw) {
    return warnOnce('no baseURL — set docvalidator.baseURL or DOCVALIDATOR_BASE_URL');
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return warnOnce(`baseURL is not a valid URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return warnOnce(`baseURL must be http(s), got ${url.protocol}`);
  }
  if (url.username || url.password) {
    return warnOnce('baseURL must not carry credentials');
  }

  const allowed = config.allowedAddresses?.filter((entry): entry is string => !!entry);
  if (allowed?.length) {
    const target = url.port ? `${url.hostname}:${url.port}` : url.hostname;
    if (!allowed.includes(target)) {
      return warnOnce(`baseURL host ${target} is not in docvalidator.allowedAddresses`);
    }
  }
  return raw.replace(/\/+$/, '');
}

/**
 * Resolves the `docvalidator` block, or `undefined` when the integration cannot
 * run. Never throws: a broken config must not stop the server — the routes just
 * answer 404 and uploads fail with a clear error.
 */
export function resolveDocvalidatorConfig(
  config: TDocvalidatorConfig | undefined,
): DocvalidatorRuntimeConfig | undefined {
  if (!config || config.enabled !== true) {
    return undefined;
  }

  const baseURL = resolveBaseURL(config);
  if (!baseURL) {
    return undefined;
  }
  const serviceToken = (config.serviceToken ?? process.env.DOCVALIDATOR_SERVICE_TOKEN ?? '').trim();
  if (!serviceToken) {
    return warnOnce('no serviceToken — set docvalidator.serviceToken or DOCVALIDATOR_SERVICE_TOKEN');
  }

  const webURL = (config.webURL ?? '').trim().replace(/\/+$/, '');
  const dochubMCP = resolveDochubMCP(config);
  return {
    baseURL,
    serviceToken,
    ...(webURL ? { webURL } : {}),
    ...(dochubMCP ? { dochubMCP } : {}),
    requestTimeoutMs: config.requestTimeoutMs ?? 60000,
  };
}

/** Optional until the operator wires DocHub's MCP; uploads fail with a clear error. */
function resolveDochubMCP(
  config: TDocvalidatorConfig,
): DocvalidatorRuntimeConfig['dochubMCP'] | undefined {
  const url = (config.dochubMCPURL ?? process.env.DOCHUB_MCP_AGENTS_URL ?? '').trim();
  const serviceToken = (
    config.dochubServiceToken ??
    process.env.DOCHUB_MCP_SERVICE_TOKEN ??
    ''
  ).trim();
  if (!url || !serviceToken) {
    return undefined;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      warnOnce(`dochubMCPURL must be http(s), got ${parsed.protocol}`);
      return undefined;
    }
  } catch {
    warnOnce(`dochubMCPURL is not a valid URL: ${url}`);
    return undefined;
  }
  return { url: url.replace(/\/+$/, ''), serviceToken };
}

/** Whether the DocValidator routes should answer at all. */
export function isDocvalidatorConfigured(appConfig: Pick<AppConfig, 'docvalidator'> | undefined): boolean {
  return resolveDocvalidatorConfig(appConfig?.docvalidator) != null;
}
