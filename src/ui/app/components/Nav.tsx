const PAGES = [
  { href: '/__mockr/', label: 'Overview' },
  { href: '/__mockr/ui/routes', label: 'Routes' },
  { href: '/__mockr/ui/console', label: 'Console' },
  { href: '/__mockr/ui/traffic', label: 'Traffic' },
  { href: '/__mockr/ui/scenarios', label: 'Scenarios' },
  { href: '/__mockr/ui/settings', label: 'Settings' },
];

/** Plain links, not client-side routing: every page is its own document, so a
 *  deep link pasted into a bug report opens exactly that page. */
export function Nav({ current }: { current: string }) {
  return (
    <header className="sticky top-0 z-20 border-b border-line bg-panel">
      <div className="mx-auto flex max-w-[72rem] flex-wrap items-center gap-4 px-4 py-2.5">
        <div className="font-bold tracking-tight">
          mockr <span className="ml-1 text-xs font-normal text-muted">control panel</span>
        </div>
        <nav className="ml-auto flex flex-wrap gap-0.5">
          {PAGES.map((page) => (
            <a
              key={page.href}
              href={page.href}
              aria-current={page.href === current ? 'page' : undefined}
              className={`rounded-md px-2.5 py-1 no-underline ${
                page.href === current
                  ? 'bg-accent-soft font-semibold text-accent'
                  : 'text-muted hover:bg-accent-soft hover:text-accent'
              }`}
            >
              {page.label}
            </a>
          ))}
        </nav>
      </div>
    </header>
  );
}
