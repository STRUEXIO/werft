import { WorkspaceSymbol } from '../ui/WorkspaceSymbol.js';
import { isLinkGuestEmail } from '@werft/domain';
import { useQuery } from '@tanstack/react-query';
import type { BrandingDto } from '@werft/contracts';
import { api } from '../platform/api.js';
import { accentStyle } from '../platform/branding.js';
import { InsightStyleContext, ProjectCoverContext } from '../platform/insightStyle.js';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { clearPersisted } from '../platform/persist.js';
import { clearDecisionDrafts } from '../platform/decisionDrafts.js';
import { clearDocDrafts } from '../features/docs/localDrafts.js';
import { Link, useNavigate } from '@tanstack/react-router';
import { Building2, ArrowLeftRight, ChevronDown, Clock3, Home, LogOut, Search, Shield, Sun, SunMoon, UserRound } from 'lucide-react';
import { language, t } from '../i18n/index.js';
import { queryClient, useConfig, useMe } from '../platform/queries.js';
import { syncDisplay, syncLanguage, useDisplayPrefs, useResolvedTheme } from '../platform/display.js';
import { useOutboxStatus } from '../platform/outbox.js';
import { realtime, useConnectionStatus } from '../platform/realtime.js';
import { outbox } from '../platform/sync.js';
import { hasUnsafe, useProblems } from '../platform/saveStatus.js';
import { toast } from '../platform/toast.js';
import { Button } from '../ui/ui.js';
import { clearTitleReviews, TitleReview } from '../platform/titleReview.js';
import { Toaster } from '../ui/Toaster.js';
import { InboxButton } from '../features/inbox/Inbox.js';
import { ChatButton } from '../features/messenger/ChatButton.js';
import { Menu, MenuItem, MenuSeparator } from '../ui/Menu.js';
const ProfilePanel = lazy(() => import('../features/account/ProfilePanel.js'));
const DisplaySheet = lazy(() => import('../features/account/DisplaySettings.js'));
const HintCard = lazy(() => import('../features/hints/HintCard.js'));
import { forgetHintStates, useActiveHint } from '../features/hints/hints.js';
import { CommandPalette, openPalette } from '../features/palette/CommandPalette.js';
import { openSwitcher, recordProject } from '../features/switcher/ProjectSwitcher.js';
import { PreviewBanner } from '../features/project/PreviewBanner.js';

/** AF08: at most one situational suggestion; the card loads only when there is one */
function HintHost() {
  const hint = useActiveHint();
  return hint ? (
    <Suspense fallback={null}>
      <HintCard key={hint.id} hint={hint} />
    </Suspense>
  ) : null;
}

/** Projects later show their own calm head (island principle). */
export function Shell({
  children,
  island,
  actions,
  wide,
}: {
  children: ReactNode;
  /** `pending`: Project name still unknown – head stands with loading structure (0.157, ADR 0163) */
  island?: { name: string; color?: string | null; id?: string; workspaceId?:string; pending?: boolean };
  actions?: ReactNode;
  wide?: boolean;
}) {
  const shellRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const measure = () => {
      const h = header.hasAttribute('data-shell-hidden') ? '0px' : `${header.getBoundingClientRect().height}px`;
      shellRef.current?.style.setProperty('--shell-header-height', h);
      // 0.206.0 (ADR 0213): docked sidebars (portal outside the frame) start under the header
      document.documentElement.style.setProperty('--shell-header-height', h);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    measure();
    // 0.338.0: on the mobile phone (under sm), the header disappears when scrolling down and comes back when scrolling up –
    // more space for tasks and board. From sm (tablet, desktop) it remains fixed as before.
    const small = matchMedia('(max-width: 639.98px)');
    let last = scrollY;
    let hidden = false;
    const set = (hide: boolean) => {
      if (hide === hidden) return;
      hidden = hide;
      header.toggleAttribute('data-shell-hidden', hide);
      const h = hide ? '0px' : `${header.getBoundingClientRect().height}px`;
      shellRef.current?.style.setProperty('--shell-header-height', h);
      document.documentElement.style.setProperty('--shell-header-height', h);
    };
    const onScroll = () => {
      const y = scrollY;
      // When pulling (board) the header remains as it is – otherwise everything moves under the finger
      if (document.documentElement.hasAttribute('data-dragging')) { last = y; return; }
      if (!small.matches || header.contains(document.activeElement)) set(false);
      else if (y < header.offsetHeight) set(false);
      else if (y > last + 6) set(true);
      else if (y < last - 6) set(false);
      last = y;
    };
    const onMedia = () => !small.matches && set(false);
    addEventListener('scroll', onScroll, { passive: true });
    small.addEventListener('change', onMedia);
    return () => {
      observer.disconnect();
      removeEventListener('scroll', onScroll);
      small.removeEventListener('change', onMedia);
    };
  }, []);
  const me = useMe();
  const config = useConfig();
  const appearance = useQuery({
    queryKey: ['appearance', `/api/appearance/project/${island?.id}`],
    queryFn: () => api.get<BrandingDto>(`/api/appearance/project/${island?.id}`),
    enabled: !!island?.id,
  });
  const projectColor = appearance.data?.effective.color ?? island?.color;
  // ADR 0373: project pages fitted (≤ 90rem, centred like the lobby) unless the person chose the full width
  const prefs = useDisplayPrefs();
  const fitted = !!island && prefs.width !== 'full';
  const lobbyTarget = island?.workspaceId && me.data?.workspaces.some((w) => w.id === island.workspaceId) ? island.workspaceId : undefined;
  const projectLogo = appearance.data?.effective.logo;
  // ADR 0225: Recently opened projects for “Change project” (identities only, only on this device)
  useEffect(() => { if (island?.id && !island.pending && me.data?.user.id) recordProject(me.data.user.id, island.id); }, [island?.id, island?.pending, me.data?.user.id]);
  useEffect(() => { document.title = island ? `${island.name} · ${config.data?.instanceName ?? t('app.name')}` : config.data?.instanceName ?? t('app.name'); }, [island?.name, config.data?.instanceName]);
  const status = useConnectionStatus();
  const connected = status === 'online';
  const [showDisconnect, setShowDisconnect] = useState(false);
  useEffect(() => {
    // Restart the grace period on foregrounding, not on every reconnect attempt.
    let timer: ReturnType<typeof setTimeout>;
    function reset() {
      clearTimeout(timer);
      setShowDisconnect(false);
      if (!connected && !document.hidden) timer = setTimeout(() => setShowDisconnect(true), 3000);
    }
    reset();
    document.addEventListener('visibilitychange', reset);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', reset);
    };
  }, [connected]);
  const box = useOutboxStatus(outbox);
  const navigate = useNavigate();
  const [profile, setProfile] = useState(() => new URLSearchParams(location.search).has('loginMethods'));
  const [look, setLook] = useState(false);
  // 0.151 (ADR 0153): Account selection of the display (or bring a device selection into the account)
  useEffect(() => syncDisplay(me.data), [me.data]);
  useEffect(() => syncLanguage(me.data), [me.data]);
  const theme = useResolvedTheme();
  // Logo per mode; if the appropriate version is missing, the other one is on a contrasting plaque (never white on white)
  const lightLogo = config.data?.logo ?? null,
    darkLogo = config.data?.logoDark ?? null;
  const logoSrc = theme === 'dark' ? (darkLogo ?? lightLogo) : (lightLogo ?? darkLogo);
  const logoPlate = theme === 'dark' ? !darkLogo && !!lightLogo : !lightLogo && !!darkLogo;
  useEffect(() => {
    const fav = config.data?.favicon;
    if (!fav) return;
    for (const l of document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')) {
      l.href = fav;
      l.removeAttribute('sizes');
      l.type = fav.slice(5, fav.indexOf(';'));
    }
  }, [config.data?.favicon]);
  const linkGuest = isLinkGuestEmail(me.data?.user.email);

  async function signOut(force = false) {
    // Do not tacitly reject open changes
    // Briefing Working day A0.1: even drafts that are only in memory are lost when logging out
    const unsafe = hasUnsafe();
    if (!force && (box.pending > 0 || unsafe)) {
      toast(box.pending > 0 ? t('sync.signOutPending', { n: box.pending }) : t('save.signOutUnsafe'), {
        kind: 'error',
        ms: 10_000,
        action: { label: t('sync.signOutAnyway'), run: () => void signOut(true) },
      });
      return;
    }
    if (force) outbox.discardMine();
    if (me.data) {
      clearDocDrafts(me.data.user.id);
      clearDecisionDrafts(me.data.user.id);
    }
    outbox.setUser(null);
    clearTitleReviews();
    realtime.stop();
    // P23: Push for this browser ends with session
    await import('../platform/push.js').then(m => m.disablePush()).catch(() => null);
    // 0.200.0: Auth client load only when logging out – better-auth does not belong in the start package (F13)
    await (await import('../platform/auth.js')).authClient.signOut();
    queryClient.clear();
    await clearPersisted();
    forgetHintStates();
    await navigate({ to: '/anmelden' });
  }

  return (
    <div ref={shellRef} className="min-h-dvh" style={accentStyle(config.data?.color)}>
      {/* F9 (ADR 0286): skip link – first stop for keyboard and screen reader users (WCAG 2.4.1) */}
      <a href="#inhalt" data-skip-link="" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:shadow-lg dark:focus:bg-zinc-900">{t('shell.skip')}</a>
      <PreviewBanner />
      <header ref={headerRef} data-shell-header="" className="sticky top-0 z-20 transition-transform duration-200 motion-reduce:transition-none max-sm:data-[shell-hidden]:-translate-y-full border-b border-zinc-200 bg-white pt-[env(safe-area-inset-top,0px)] dark:border-zinc-800 dark:bg-zinc-950">
        <div data-shell-grid="" className="grid min-h-12 xl:min-h-16 grid-cols-[minmax(0,1fr)_auto] items-center gap-1 px-2 sm:gap-3 sm:px-4 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,28rem)_minmax(0,1fr)] lg:px-6">
          <nav aria-label={t('shell.navigation')} className="flex min-w-0 items-center gap-1 sm:gap-3">
            <Link to="/" search={lobbyTarget ? { w: lobbyTarget } : {}} aria-label={config.data?.instanceName ?? t('app.name')} className="mr-1 shrink-0 rounded-lg p-1 max-[420px]:hidden">
              <img src={logoSrc ?? '/icon.svg'} alt="" data-logo={logoSrc === darkLogo && darkLogo ? 'dark' : logoSrc ? 'light' : 'werft'} className={`size-8 object-contain ${logoPlate ? (theme === 'dark' ? 'rounded-md bg-white p-0.5' : 'rounded-md bg-zinc-900 p-0.5') : ''}`} />
            </Link>
            <Link
              to="/"
              // 0.315.1: from a project to the lobby Sone Workgroup – even if the browser is not allowed to store anything ()iPad
              search={lobbyTarget ? { w: lobbyTarget } : {}}
              activeOptions={{ exact: true, includeSearch: false }}
              activeProps={{ className: 'bg-zinc-100 font-semibold dark:bg-zinc-800' }}
              className="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-2 text-sm whitespace-nowrap sm:px-3"
            >
              {/* ADR 0249: on mobile only symbols (the wider font let the captions run into each other) – caption remains for screen readers */}
              <Home className="size-4 shrink-0" aria-hidden /> <span data-shell-nav-label="" className="max-sm:sr-only">{t('lobby.title')}</span>
            </Link>
            <Link
              to="/heute"
              activeProps={{ className: 'bg-zinc-100 font-semibold dark:bg-zinc-800' }}
              className="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-2 text-sm whitespace-nowrap sm:px-3"
            >
              <Sun className="size-4 shrink-0" aria-hidden /> <span data-shell-nav-label="" className="max-sm:sr-only">{t('myday.title')}</span>
            </Link>
            {/* ADR 0225: Change project – also to other workspaces, without detour via the lobby */}
            {!!me.data?.workspaces.length && (
              <button
                type="button"
                onClick={() => openSwitcher()}
                title={t('switcher.open')}
                aria-label={t('switcher.open')}
                data-shell-switcher=""
                className="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-2 text-sm whitespace-nowrap hover:bg-zinc-100 sm:px-3 dark:hover:bg-zinc-800"
              >
                <ArrowLeftRight className="size-4" aria-hidden /> <span data-shell-nav-label="" className="max-md:sr-only">{t('switcher.button')}</span>
              </button>
            )}
          </nav>
          <form
            role="search"
            data-shell-search=""
            className="hidden lg:block"
            onSubmit={(e) => {
              e.preventDefault();
              openPalette();
            }}
          >
            <label className="flex min-h-11 items-center gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-zinc-500 focus-within:border-[var(--color-accent)] dark:border-zinc-700 dark:bg-zinc-900">
              <Search className="size-4 shrink-0" aria-hidden />
              <input
                aria-label={t('shell.search')}
                placeholder={island ? t('shell.searchProject') : t('shell.searchAll')}
                className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                value=""
                onChange={(e) => openPalette(e.target.value)}
                onClick={() => openPalette()}
              />
              <kbd className="shrink-0 text-xs">Ctrl K</kbd>
            </label>
          </form>
          <div className="flex items-center justify-end gap-1 sm:gap-2">
            <div data-shell-sync="" className="hidden items-center gap-2 border-r border-zinc-200 pr-3 xl:flex dark:border-zinc-800">
              <SyncStatus status={status} showDisconnect={showDisconnect} pending={box.pending} waiting={box.waiting} />
              <span aria-hidden title={status} className={`size-2 rounded-full ${status === 'online' && !box.waiting ? 'bg-emerald-500' : 'bg-amber-500'}`} />
            </div>
            <UnsavedButton />
            <button type="button" className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-zinc-100 lg:hidden dark:hover:bg-zinc-800" data-shell-search-btn="" onClick={() => openPalette()} aria-label={t('palette.open')}>
              <Search className="size-4" aria-hidden />
            </button>
            {me.data && <InboxButton />}
            {me.data && <ChatButton userId={me.data.user.id} />}
            {me.data && (
              <div className="ml-1 border-l border-zinc-200 pl-1 sm:pl-3 dark:border-zinc-800">
                <Menu
                  label={t('profile.menu')}
                  trigger={
                    <span aria-hidden className="grid size-9 overflow-hidden rounded-full bg-zinc-200 place-items-center text-sm font-semibold text-zinc-700 dark:bg-zinc-700 dark:text-zinc-100">
                      {me.data.user.image ? (
                        <img src={me.data.user.image} alt="" className="size-full object-cover" />
                      ) : (
                        <span data-glyph={me.data.user.name
                          .split(/\s+/)
                          .slice(0, 2)
                          .map((x) => x[0])
                          .join('')
                          .toUpperCase()} />
                      )}
                    </span>
                  }
                >
                  <div className="max-w-64 border-b border-zinc-200 px-3 py-3 dark:border-zinc-700">
                    <p className="truncate text-sm font-semibold">{me.data.user.name}</p>
                    <p className="truncate text-xs text-zinc-500">{linkGuest ? t('linkGuest.session') : me.data.user.email}</p>
                  </div>
                  {/* N01: Link guests have no account to manage and no workgroups */}
                  {!linkGuest && (
                    <MenuItem onSelect={() => setTimeout(() => setProfile(true), 0)}>
                      <UserRound className="size-4" aria-hidden />
                      {t('profile.edit')}
                    </MenuItem>
                  )}
                  <MenuItem onSelect={() => setTimeout(() => setLook(true), 0)} data-menu-action="look">
                    <SunMoon className="size-4" aria-hidden />
                    {t('look.menu')}
                  </MenuItem>
                  {/* F12 (ADR 0288): My Times and Evaluation */}
                  {!linkGuest && me.data.workspaces.some((w) => w.role && w.role !== 'guest') && (
                    <MenuItem onSelect={() => void navigate({ to: '/zeiten' })} data-menu-action="times">
                      <Clock3 className="size-4" aria-hidden />
                      {t('shell.times')}
                    </MenuItem>
                  )}
                  {/* ADR 0348: Service provider directory */}
                  {!linkGuest && me.data.workspaces.some((w) => w.role && w.role !== 'guest') && (
                    <MenuItem onSelect={() => void navigate({ to: '/dienstleister', search: lobbyTarget ? { w: lobbyTarget } : {} })} data-menu-action="providers">
                      <Building2 className="size-4" aria-hidden />
                      {t('shell.providers')}
                    </MenuItem>
                  )}
                  {!linkGuest && (
                    <MenuItem onSelect={() => void navigate({ to: '/arbeitsgruppen' })}>
                      <WorkspaceSymbol />
                      {t('shell.workspaces')}
                    </MenuItem>
                  )}
                  {!linkGuest && !me.data.user.isInstanceAdmin && !me.data.user.adminScopes?.length &&
                    document.querySelector('meta[name="werft-demo-admin"][content="preview"]') && (
                    <MenuItem onSelect={() => window.location.assign('/demo-admin/index.html?lang=' + language)}>
                      <Shield className="size-4" aria-hidden />
                      {t('shell.admin')}
                    </MenuItem>
                  )}
                  {(me.data.user.isInstanceAdmin || !!me.data.user.adminScopes?.length) && (
                    <MenuItem onSelect={() => void navigate({ to: '/verwaltung' })}>
                      <Shield className="size-4" aria-hidden />
                      {t('shell.admin')}
                    </MenuItem>
                  )}
                  <MenuSeparator />
                  <MenuItem onSelect={() => void signOut()}>
                    <LogOut className="size-4" aria-hidden />
                    {t('lobby.signOut')}
                  </MenuItem>
                </Menu>
              </div>
            )}
          </div>
        </div>
        <div className="min-h-5 px-4 pb-1 text-xs xl:hidden">
          <SyncStatus status={status} showDisconnect={showDisconnect} pending={box.pending} waiting={box.waiting} />
        </div>
        {island && (
          <div className="border-t border-zinc-200 bg-zinc-50/80 dark:border-zinc-800 dark:bg-zinc-900/50">
          {/* ADR 0373: the project row lines up with the fitted page below */}
          {/* min-height without the wrapper's 1px border: the header keeps its height (boards near the fold depend on it) */}
          <div className={`mx-auto flex min-h-[calc(4rem-1px)] items-center gap-3 px-4 lg:px-6 ${fitted ? 'max-w-[90rem]' : ''}`} data-shell-project-row="">
            <span aria-hidden className="h-8 w-1 shrink-0 rounded-full" style={{ background: projectColor ?? 'var(--color-accent)' }} />
            {projectLogo && <img src={projectLogo} alt="" className="size-9 shrink-0 rounded object-contain" />}
            {island.pending ? (
              <span aria-hidden className="block h-5 w-48 max-w-[50%] flex-1 rounded-md bg-zinc-200/70 dark:bg-zinc-800/70" />
            ) : (
              <h1 className="min-w-0 flex-1 text-base font-semibold">
                {/* ADR 0225: the project title opens the changer */}
                <button type="button" disabled={!island.workspaceId} onClick={() => openSwitcher(island.workspaceId)} title={t('switcher.titleButton', { name: island.name })} aria-label={t('switcher.titleButton', { name: island.name })} data-island-switch="" className="group -ml-2 inline-flex max-w-full items-center gap-1 rounded-lg px-2 py-1 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800">
                  <span className="min-w-0 max-sm:line-clamp-2 sm:truncate">{island.name}</span>
                  <ChevronDown className="size-4 shrink-0 text-zinc-400 group-hover:text-zinc-600 dark:group-hover:text-zinc-300" aria-hidden />
                </button>
              </h1>
            )}
            <div className="flex shrink-0 items-center gap-1 border-l border-zinc-200 pl-3 dark:border-zinc-700">{actions}</div>
          </div>
          </div>
        )}
      </header>
      <main id="inhalt" tabIndex={-1} data-shell-main="" style={accentStyle(projectColor)} data-shell-width={island ? (fitted ? 'fit' : 'full') : undefined} className={`mx-auto min-w-0 focus:outline-none px-4 py-4 lg:px-6 ${island ? (fitted ? 'max-w-[90rem]' : 'max-w-none') : wide ? 'max-w-none' : 'max-w-6xl'}`}>
        <InsightStyleContext.Provider value={appearance.data?.effective.insights ?? 'dark'}><ProjectCoverContext.Provider value={island ? appearance.data?.cover : undefined}>{children}</ProjectCoverContext.Provider></InsightStyleContext.Provider>
      </main>
      {profile && (
        <Suspense fallback={null}>
          <ProfilePanel onClose={() => setProfile(false)} />
        </Suspense>
      )}
      {look && (
        <Suspense fallback={null}>
          <DisplaySheet signedIn={!!me.data} onClose={() => setLook(false)} />
        </Suspense>
      )}
      <span className="sr-only" data-announcement="" aria-live="polite" aria-atomic="true" />
      <Toaster />
      <TitleReview />
      <HintHost />
      {me.data && <CommandPalette />}
    </div>
  );
}

/**
 * Memory level in the head: silent as long as everything is stored and connected. Open changes appear only
 * after a short time (no flicker with normal storage); offline is the number of waiting changes.
 */
/**
 * ADR 0175 (A09): Unsaved changes remain accessible after closing – a permanent warning in the head returns to
 * the affected task until the error is fixed or deliberately hidden.
 */
const UnsavedPanel = lazy(() => import('./UnsavedButton.js'));
function UnsavedButton() {
  const problems = useProblems();
  return problems.length ? <Suspense fallback={null}><UnsavedPanel /></Suspense> : null;
}

function SyncStatus({ status, pending, waiting, showDisconnect }: { showDisconnect: boolean; status: string; pending: number; waiting: boolean }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!pending) return setSlow(false);
    const timer = setTimeout(() => setSlow(true), 1500);
    return () => clearTimeout(timer);
  }, [pending > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  let text: string | null = null;
  if (pending && (waiting || status !== 'online')) text = pending === 1 ? t('sync.waitingOne') : t('sync.waiting', { n: pending });
  else if (pending && slow) text = pending === 1 ? t('sync.pendingOne') : t('sync.pending', { n: pending });
  else if (showDisconnect && status === 'offline') text = t('common.offline');
  else if (showDisconnect && status === 'connecting') text = t('common.reconnecting');
  return (
    <span
      role="status"
      data-testid="sync-status"
      title={showDisconnect && status === 'offline' ? t('offline.reading') : undefined}
      className="max-w-[45vw] truncate text-xs text-amber-700 dark:text-amber-400"
    >
      {text}
    </span>
  );
}
