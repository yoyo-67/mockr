import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { ToastHost } from './components/toast.js';
import { OverviewPage } from './pages/OverviewPage.js';
import { RoutesPage } from './pages/RoutesPage.js';
import { ConsolePage } from './pages/ConsolePage.js';
import { TrafficPage } from './pages/TrafficPage.js';
import { ScenariosPage } from './pages/ScenariosPage.js';
import { SettingsPage } from './pages/SettingsPage.js';

/**
 * Entry point. The server serves the same shell for every panel route and this
 * picks the page from the path — so each page stays a real URL (deep links,
 * back button, bug reports) without a router dependency.
 */

const PAGES: Record<string, () => React.JSX.Element> = {
  '': OverviewPage,
  routes: RoutesPage,
  console: ConsolePage,
  traffic: TrafficPage,
  scenarios: ScenariosPage,
  settings: SettingsPage,
};

function pageIdFromPath(pathname: string): string {
  const match = pathname.match(/^\/__mockr\/ui\/([^/]*)\/?$/);
  return match ? match[1] : '';
}

export function App({ pathname = location.pathname }: { pathname?: string }) {
  const Page = PAGES[pageIdFromPath(pathname)] ?? OverviewPage;
  return (
    <ToastHost>
      <Page />
    </ToastHost>
  );
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
