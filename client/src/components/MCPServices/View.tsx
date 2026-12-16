import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { buttonVariants } from '@librechat/client';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { request } from 'librechat-data-provider';
import { getChatPath, getServiceTarget } from './links';
import { MCPServiceViewsContext } from './context';
import { useLocalize } from '~/hooks';

/** Bounded self-healing: a re-bootstrap after a detected proxy 401 must not loop forever. */
const MAX_SESSION_RETRIES = 2;

export default function MCPServiceView() {
  const localize = useLocalize();
  const services = useContext(MCPServiceViewsContext);
  const { serviceId } = useParams();
  const { hash, state } = useLocation();
  const chatPath = getChatPath(typeof state?.chatPath === 'string' ? state.chatPath : undefined);
  const entries = Object.entries(services ?? {});
  const service = entries.find(([id]) => id === serviceId)?.[1];
  const target = service && getServiceTarget(service, hash);
  const isCatalog = !serviceId && entries.length > 0;
  const sessionApi = service?.sessionApi;
  const isCrossOrigin = target != null && target.origin !== window.location.origin;
  const canEmbed = target != null && (isCrossOrigin || sessionApi != null);
  /** `sessionApi` marks a LibreChat-proxied (same-app) view: embed it via a
   *  relative path regardless of the configured origin, so it works on the real
   *  host and behind a local tunnel alike. Cross-origin services (no sessionApi)
   *  keep the absolute embed. */
  const usesSession = canEmbed && sessionApi != null;
  /** Same-origin session services embed via a RELATIVE path so the view works
   *  on the real host and behind a local tunnel alike; the `#access=…` handoff
   *  fragment must survive into the iframe URL. */
  const embedSrc =
    usesSession && target
      ? `${target.pathname}${target.search}${target.hash}`
      : target?.href;
  const title = service?.title ?? localize('com_ui_mcp_service_views');

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [sessionReady, setSessionReady] = useState(false);

  useEffect(() => {
    if (!usesSession || !sessionApi) {
      return;
    }
    let cancelled = false;
    setSessionReady(false);
    request
      .get(sessionApi)
      .then(() => {
        if (!cancelled) {
          setSessionReady(true);
        }
      })
      .catch(() => {
        /** Render anyway: the proxy's 401 page is detected on load and retried. */
        if (!cancelled) {
          setSessionReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [usesSession, sessionApi, attempt]);

  const handleLoad = useCallback(() => {
    if (!usesSession) {
      return;
    }
    try {
      const doc = iframeRef.current?.contentDocument;
      if (doc?.contentType?.includes('json') && doc.body?.textContent?.includes('unauthorized')) {
        setAttempt((current) => (current < MAX_SESSION_RETRIES ? current + 1 : current));
      }
    } catch {
      /** contentDocument unavailable (navigation blocked) — nothing to probe. */
    }
  }, [usesSession]);

  return (
    <main className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-border-light px-4 py-2">
        <Link to={chatPath} className={buttonVariants({ variant: 'ghost' })}>
          <ArrowLeft aria-hidden="true" className="size-4" />
          {localize('com_ui_mcp_service_back_to_chat')}
        </Link>
        <h1 className="min-w-0 flex-1 text-lg font-semibold text-text-primary">{title}</h1>
        {target && (
          <a
            href={target.href}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({ variant: 'ghost' })}
          >
            <ExternalLink aria-hidden="true" className="size-4" />
            {localize('com_ui_mcp_service_open_external')}
          </a>
        )}
      </header>
      {isCatalog && (
        <ul className="flex flex-wrap gap-3 overflow-auto p-4">
          {entries.map(([id, view]) => (
            <li key={id}>
              <Link
                to={`/services/${id}`}
                state={{ chatPath }}
                className={buttonVariants({ variant: 'outline' })}
              >
                {view.title}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {usesSession && !sessionReady && (
        <p className="p-4 text-text-secondary">{localize('com_ui_loading')}</p>
      )}
      {canEmbed && (!usesSession || sessionReady) && embedSrc && (
        <iframe
          ref={usesSession ? iframeRef : undefined}
          key={usesSession ? `${embedSrc}#${attempt}` : embedSrc}
          src={embedSrc}
          title={title}
          className="min-h-0 w-full flex-1"
          referrerPolicy="no-referrer"
          sandbox="allow-downloads allow-forms allow-same-origin allow-scripts"
          onLoad={usesSession ? handleLoad : undefined}
        />
      )}
      {!isCatalog && !canEmbed && (
        <p className="p-4 text-text-secondary">{localize('com_ui_mcp_service_unavailable')}</p>
      )}
    </main>
  );
}
