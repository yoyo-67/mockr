import type { ReactNode } from 'react';
import { Nav } from './Nav.js';

export function Page({
  href,
  title,
  subtitle,
  children,
}: {
  href: string;
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <>
      <Nav current={href} />
      <main className="mx-auto max-w-[72rem] px-4 pt-5 pb-16">
        <h1 className="text-[1.35rem] font-semibold tracking-tight">{title}</h1>
        {subtitle ? <p className="mt-0.5 mb-5 text-muted">{subtitle}</p> : <div className="mb-5" />}
        {children}
      </main>
    </>
  );
}
