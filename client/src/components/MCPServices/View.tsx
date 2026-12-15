import { useContext } from 'react';
import { buttonVariants } from '@librechat/client';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { getChatPath, getServiceTarget } from './links';
import { MCPServiceViewsContext } from './context';
import { useLocalize } from '~/hooks';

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
  const canEmbed = target && target.origin !== window.location.origin;
  const title = service?.title ?? localize('com_ui_mcp_service_views');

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
      {canEmbed && (
        <iframe
          key={target.href}
          src={target.href}
          title={title}
          className="min-h-0 w-full flex-1"
          referrerPolicy="no-referrer"
          sandbox="allow-downloads allow-forms allow-same-origin allow-scripts"
        />
      )}
      {!isCatalog && !canEmbed && (
        <p className="p-4 text-text-secondary">{localize('com_ui_mcp_service_unavailable')}</p>
      )}
    </main>
  );
}
