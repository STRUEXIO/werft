import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import type { MessengerInboxDto } from '@werft/contracts';
import { api, newOpId } from '../../platform/api.js';
import { t } from '../../i18n/index.js';
import './actions.js';
const Messenger = lazy(() => import('./Messenger.js'));

export function ChatButton({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false), [target, setTarget] = useState<string>();
  const q = useQuery({ queryKey: ['messenger', userId, 'inbox'], queryFn: () => api.get<MessengerInboxDto>('/api/messenger'), refetchInterval: 30_000, gcTime: 0 });
  const activeAt = useRef(Date.now());
  useEffect(() => {
    const tab = newOpId(), active = () => { activeAt.current = Date.now(); };
    const beat = () => { if (document.visibilityState === 'visible') void api.post('/api/messenger/heartbeat', { tab, active: Date.now() - activeAt.current < 300_000 }).catch(() => {}); };
    const hash = () => { const id = /^#chat=([0-9a-f-]{36}|assistant)$/.exec(location.hash)?.[1]; if (id) { setTarget(id); setOpen(true); } };
    hash(); beat(); const timer = setInterval(beat, 25_000);
    window.addEventListener('pointerdown', active, { passive: true }); window.addEventListener('keydown', active); window.addEventListener('hashchange', hash);
    document.addEventListener('visibilitychange', beat);
    return () => { clearInterval(timer); window.removeEventListener('pointerdown', active); window.removeEventListener('keydown', active); window.removeEventListener('hashchange', hash); document.removeEventListener('visibilitychange', beat); };
  }, [userId]);
  const unread = (q.data?.conversations ?? []).reduce((n, c) => n + (c.muted ? 0 : c.unread), 0) + (q.data?.projects ?? []).reduce((n, p) => n + p.unread, 0);
  return <><button className="relative grid size-11 shrink-0 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label={t('messenger.title')} title={t('messenger.title')} onClick={() => { setTarget(undefined); setOpen(true); }}><MessageCircle className="size-5" />{unread > 0 && <span className="absolute right-0 top-0 rounded-full bg-accent px-1 text-[10px] text-on-accent">{unread > 99 ? '99+' : unread}</span>}</button>{open && <Suspense fallback={null}><Messenger userId={userId} inbox={q.isError ? undefined : q.data} error={q.error?.message} initial={target} onClose={() => { setOpen(false); if (location.hash.startsWith('#chat=')) history.replaceState(null, '', location.pathname + location.search); }} /></Suspense>}</>;
}
