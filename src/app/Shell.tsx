import { useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { MoreHorizontal } from 'lucide-react';
import { Dialog } from '../components/Dialog.tsx';
import { useStudio } from '../store/studio.ts';
import { BrandMark } from './BrandMark.tsx';
import { UpdateBanner } from './UpdateBanner.tsx';
import { usePwaUpdate } from '../pwa/usePwaUpdate.ts';
import { NAV_ITEMS, type NavItem } from './nav.ts';

function ConnectionChip({ compact = false }: { compact?: boolean }) {
  const connections = useStudio((state) => state.connections);
  const eventState = useStudio((state) => state.eventState);
  const enabledCount = connections.filter((connection) => connection.enabled).length;
  const reconnecting = eventState === 'reconnecting';
  const label = reconnecting
    ? 'Reconnecting…'
    : enabledCount === 0
      ? 'No connections'
      : `${enabledCount} connection${enabledCount === 1 ? '' : 's'}`;
  const description = reconnecting
    ? `${enabledCount} enabled connection${enabledCount === 1 ? '' : 's'} · Reconnecting…`
    : label;
  const tone = reconnecting
    ? 'conn-chip--reconnecting'
    : enabledCount === 0
      ? 'conn-chip--empty'
      : 'conn-chip--ok';
  const classes = ['conn-chip', tone, compact ? 'conn-chip--compact' : ''].filter(Boolean).join(' ');
  const body = (
    <>
      <span className="conn-chip__dot" aria-hidden="true" />
      <span className="conn-chip__text">{label}</span>
    </>
  );
  const hasConnectionsRoute = NAV_ITEMS.some((item) => item.to === '/connections');
  if (hasConnectionsRoute) {
    return (
      <Link to="/connections" className={classes} aria-label={`Connections: ${description}`}>
        {body}
      </Link>
    );
  }
  return (
    <div className={classes} role="status" aria-label={`Connections: ${description}`}>
      {body}
    </div>
  );
}

function navLinkClass({ isActive }: { isActive: boolean }): string {
  return ['nav-link', isActive ? 'nav-link--active' : ''].filter(Boolean).join(' ');
}

function DesktopNav({
  items,
  label,
}: {
  items: NavItem[];
  label: string;
}) {
  if (items.length === 0) {
    return null;
  }
  return (
    <ul className="nav-list" aria-label={label}>
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <li key={item.to}>
            <NavLink to={item.to} end={item.end} className={navLinkClass}>
              <Icon size={18} aria-hidden="true" />
              <span>{item.label}</span>
            </NavLink>
          </li>
        );
      })}
    </ul>
  );
}

function MoreSheet({
  open,
  onClose,
  items,
}: {
  open: boolean;
  onClose: () => void;
  items: NavItem[];
}) {
  const connections = useStudio((state) => state.connections);
  const enabledCount = connections.filter((connection) => connection.enabled).length;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="More"
      description="Studio tools, connections, and preferences."
      size="sm"
      className="more-sheet"
    >
      {items.length > 0 ? (
        <ul className="more-sheet__list">
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    ['more-link', isActive ? 'more-link--active' : ''].filter(Boolean).join(' ')
                  }
                  onClick={onClose}
                >
                  <Icon size={20} aria-hidden="true" />
                  <span>{item.label}</span>
                </NavLink>
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="more-sheet__summary">
        <span className="more-sheet__summary-title">Connection summary</span>
        <ConnectionChip compact />
        <p className="more-sheet__summary-text">
          {connections.length === 0
            ? 'No connections saved yet.'
            : `${connections.length} saved · ${enabledCount} enabled`}
        </p>
      </div>
    </Dialog>
  );
}

export function Shell() {
  const location = useLocation();
  const meta = useStudio((state) => state.meta);
  const [moreSheetPath, setMoreSheetPath] = useState<string | null>(null);
  const moreOpen = moreSheetPath === location.pathname;
  const { updateReady, applyUpdate, dismiss } = usePwaUpdate();
  const moreItems = NAV_ITEMS.filter((item) => item.more === true);
  const primaryItems = NAV_ITEMS.filter((item) => item.placement === 'primary');
  const secondaryItems = NAV_ITEMS.filter((item) => item.placement === 'secondary');
  const footerItems = NAV_ITEMS.filter((item) => item.placement === 'footer');
  const mobileTabs = NAV_ITEMS.filter((item) => item.mobileTab === true);

  return (
    <div className="app-shell">
      {updateReady ? <UpdateBanner onApply={applyUpdate} onDismiss={dismiss} /> : null}
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>

      <aside className="sidebar">
        <div className="sidebar__brand">
          <Link to="/" className="brand" aria-label="Open Field home">
            <BrandMark size={36} />
            <span className="brand__text">
              <span className="brand__wordmark">Open Field</span>
              <span className="brand__caption">Local studio</span>
            </span>
          </Link>
        </div>

        <nav className="sidebar__nav" aria-label="Primary navigation">
          <DesktopNav items={primaryItems} label="Studio" />
          {secondaryItems.length > 0 ? (
            <div className="nav-divider" role="presentation" />
          ) : null}
          <DesktopNav items={secondaryItems} label="Configure" />
        </nav>

        <div className="sidebar__footer">
          {footerItems.length > 0 ? (
            <ul className="nav-list nav-list--footer" aria-label="About">
              {footerItems.map((item) => {
                const Icon = item.icon;
                return (
                  <li key={item.to}>
                    <NavLink to={item.to} end={item.end} className={navLinkClass}>
                      <Icon size={17} aria-hidden="true" />
                      <span>{item.label}</span>
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          ) : null}
          <ConnectionChip />
          <span className="sidebar__version mono">
            {meta ? `Open Field v${meta.version}` : 'Open Field'}
          </span>
        </div>
      </aside>

      <header className="mobile-topbar">
        <Link to="/" className="brand brand--mobile" aria-label="Open Field home">
          <BrandMark size={30} />
          <span className="brand__wordmark">Open Field</span>
        </Link>
        <ConnectionChip compact />
      </header>

      <main id="main-content" className="main-content" tabIndex={-1}>
        <Outlet />
      </main>

      <nav className="mobile-tabs" aria-label="Mobile navigation">
        {mobileTabs.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                ['mobile-tab', isActive ? 'mobile-tab--active' : ''].filter(Boolean).join(' ')
              }
            >
              <Icon size={21} aria-hidden="true" />
              <span>{item.label}</span>
            </NavLink>
          );
        })}
        {moreItems.length > 0 ? (
          <button
            type="button"
            className="mobile-tab mobile-tab--more"
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            onClick={() => setMoreSheetPath(location.pathname)}
          >
            <MoreHorizontal size={21} aria-hidden="true" />
            <span>More</span>
          </button>
        ) : null}
      </nav>

      <MoreSheet open={moreOpen} onClose={() => setMoreSheetPath(null)} items={moreItems} />
    </div>
  );
}
