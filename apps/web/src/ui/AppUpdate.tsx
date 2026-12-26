import { Component, type ReactNode } from 'react';
import { t } from '../i18n/index.js';
import { isModuleLoadError, reloadApp, useAppOutdated } from '../platform/appUpdate.js';
import { Button, Notice } from './ui.js';

export function AppUpdateNotice() {
  const outdated = useAppOutdated();
  return outdated ? (
    // Clickable over open windows: Radix locks the rest of the page (pointer events), a click here does not count as “next to”
    <aside role="status" data-app-update="" onPointerDownCapture={(e) => { (e.nativeEvent as PointerEvent & { werftToast?: boolean }).werftToast = true; }} className="pointer-events-auto fixed inset-x-3 bottom-3 z-[100] mx-auto flex max-w-xl flex-wrap items-center gap-3 rounded-xl border border-zinc-300 bg-white p-4 text-zinc-900 shadow-xl dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100">
      <p className="min-w-0 flex-1">{t('app.update')}</p>
      <Button variant="primary" onClick={() => void reloadApp()}>{t('app.reload')}</Button>
    </aside>
  ) : null;
}

export function ModuleLoadFailure() {
  return <div data-module-load-failure="" className="space-y-3 p-4"><Notice kind="error">{t('app.loadFailed')}</Notice><Button onClick={() => void reloadApp()}>{t('app.reload')}</Button></div>;
}

/** Keep the switcher shell and the current page alive when its lazy body is unavailable. */
export class ModuleLoadBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  override state: { error: unknown } = { error: null };
  static getDerivedStateFromError(error: unknown) { return { error }; }
  override render() {
    if (this.state.error) {
      if (isModuleLoadError(this.state.error)) return <ModuleLoadFailure />;
      throw this.state.error;
    }
    return this.props.children;
  }
}
