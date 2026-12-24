import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { LayoutDashboard, Settings } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { storage } from '../../platform/storage.js';
import { Popover } from '../../ui/Popover.js';

/** Persönlich pro Konto und Arbeitsgruppe, niemals eine Änderung der gemeinsamen Gestaltung. */
export function useLobbyHeader(userId: string | undefined, workspaceId: string | undefined) {
  const key = 'werft.lobby.header.' + userId + '.' + workspaceId;
  const [values, setValues] = useState<Record<string, boolean>>({});
  return {
    visible: values[key] ?? storage.get<boolean>(key) ?? true,
    setVisible: (value: boolean) => { setValues(old => ({ ...old, [key]: value })); storage.set(key, value); },
  };
}

export function LobbyHeaderSettings({ workspaceId, guest, visible, onChange, onCover, onArrange }: { workspaceId: string; guest: boolean; visible: boolean; onChange: (value: boolean) => void; onCover: boolean; onArrange: () => void }) {
  const [open, setOpen] = useState(false);
  return <Popover open={open} onOpenChange={setOpen} label={t('lobby.configure')} anchor={
    <button type="button" onClick={() => setOpen(v => !v)} aria-expanded={open} className={`inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm ${onCover ? 'bg-black/25 text-white hover:bg-black/40' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800'}`}>
      <Settings className="size-4" aria-hidden /><span className="sr-only sm:not-sr-only">{t('lobby.configure')}</span>
    </button>
  }>
    <div className="space-y-3 p-2">
      <h2 className="font-semibold">{t('lobby.configure')}</h2>
      <button type="button" role="switch" aria-checked={visible} onClick={() => onChange(!visible)} className="flex min-h-11 w-full items-center justify-between gap-3 text-left">
        <span>{t('lobby.showHeader')}</span>
        <span aria-hidden className={`flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 ${visible ? 'justify-end bg-[var(--color-accent)]' : 'justify-start bg-zinc-300 dark:bg-zinc-700'}`}><span className="size-5 rounded-full bg-white shadow-sm" /></span>
      </button>
      <p className="text-xs text-zinc-500">{t('lobby.headerPersonal')}</p>
      {/* ADR 0332: Widgets über und unter den Projekten */}
      <button type="button" onClick={() => (setOpen(false), onArrange())} className="flex min-h-11 w-full items-center gap-2 rounded-lg text-left text-sm hover:underline" data-lobby-arrange="">
        <LayoutDashboard className="size-4" aria-hidden />
        {t('lw.arrange')}
      </button>
      {!guest && <Link to="/w/$workspaceId/einstellungen" params={{ workspaceId }} className="inline-flex min-h-11 items-center text-sm text-[var(--color-accent-text)] hover:underline">{t('lobby.workspaceSettings')}</Link>}
    </div>
  </Popover>;
}

