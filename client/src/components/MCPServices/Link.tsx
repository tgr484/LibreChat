import { Link, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { getChatPath } from './links';

export default function ServiceLink({ to, children }: { to: string; children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <Link to={to} state={{ chatPath: getChatPath(pathname) }}>
      {children}
    </Link>
  );
}
