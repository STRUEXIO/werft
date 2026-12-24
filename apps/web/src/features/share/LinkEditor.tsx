import '../../i18n/deLazy.js';
import { copyText } from '../../platform/clipboard.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import type { ClientMessage } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import type { CollabChannel, CollabMessage } from '../../platform/realtime.js';
import { Button } from '../../ui/ui.js';
import { CollabSession, personColor, useCoEditors, useCollab, type CollabTransport } from '../docs/collab.js';
import { PageEditor } from '../docs/PageEditor.js';

/**
 * P22: Mitschreiben über einen Freigabelink (ADR 0025). Eigene WebSocket-Verbindung je Tab, ohne Konto; der Name
 * steht bei den Änderungen („Name (über Link)“). Dieselbe Sitzung wie für Mitglieder (offline weiterschreiben,
 * Zusammenführen), nur ohne Bilder hochladen, Aufgaben-Links und Kommentare.
 */
class LinkTransport implements CollabTransport {
  private ws: WebSocket | null = null;
  private channels = new Map<string, Set<CollabChannel>>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ping: ReturnType<typeof setInterval> | undefined;
  private tries = 0;
  private stopped = false;

  constructor(private url: string) {
    this.connect();
  }

  private connect() {
    if (this.stopped) return;
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.tries = 0;
      for (const set of this.channels.values()) set.forEach((c) => c.open());
      this.ping = setInterval(() => this.send({ type: 'ping' } as ClientMessage), 25_000);
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as CollabMessage & { pageId?: string };
      if (!m.pageId) return;
      this.channels.get(m.pageId)?.forEach((c) => c.message(m));
    };
    ws.onclose = (e) => {
      clearInterval(this.ping);
      for (const set of this.channels.values()) set.forEach((c) => c.close());
      // ungültige Anfrage (z. B. Name) oder zu viele Änderungen: nicht endlos neu versuchen
      if (e.code === 4400 || this.stopped) return;
      this.timer = setTimeout(() => this.connect(), Math.min(30_000, 1000 * 2 ** this.tries++));
    };
  }

  attach(pageId: string, ch: CollabChannel) {
    const set = this.channels.get(pageId) ?? new Set<CollabChannel>();
    set.add(ch);
    this.channels.set(pageId, set);
    if (this.isOpen()) ch.open();
    return () => {
      set.delete(ch);
    };
  }
  send(msg: ClientMessage) {
    if (!this.isOpen()) return false;
    this.ws!.send(JSON.stringify(msg));
    return true;
  }
  isOpen() {
    return this.ws?.readyState === WebSocket.OPEN;
  }
  count(pageId: string) {
    return this.channels.get(pageId)?.size ?? 0;
  }
  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearInterval(this.ping);
    this.ws?.close();
  }
}

export function LinkEditor({ token, pass, pageId, name, onRename, onEnded }: { token: string; pass: string; pageId: string; name: string; onRename: () => void; onEnded?: () => void }) {
  const [session, setSession] = useState<CollabSession | null>(null);
  const transport = useRef<LinkTransport | null>(null);
  const editor = useRef<Editor | null>(null);
  const [copied, setCopied] = useState(false);
  const user = useMemo(() => ({ name: `${name} (${t('share.viaLinkShort')})`, color: personColor(`~${name}`) }), [name]);
  useEffect(() => {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}/api/s/${encodeURIComponent(token)}/collab?name=${encodeURIComponent(name)}${pass ? `&p=${encodeURIComponent(pass)}` : ''}`;
    const tx = new LinkTransport(url);
    transport.current = tx;
    const s = new CollabSession(pageId, `link:${token.slice(0, 12)}:${name}`, user, tx);
    setSession(s);
    return () => {
      s.close();
      tx.stop();
    };
  }, [token, pass, pageId, name, user]);
  const snap = useCollab(session);
  const others = useCoEditors(session, snap?.generation ?? 0);
  // Audit F11: Ein endgültiger Fehler (Link zurückgezogen, neues Passwort, nur noch lesen) beendet das Mitschreiben –
  // keine Eingabe mehr, keine Mitschreibenden, keine neuen Verbindungsversuche. Der Text bleibt lesbar und kopierbar.
  const lost = snap?.state === 'error';
  useEffect(() => {
    if (!lost) return;
    transport.current?.stop();
    onEnded?.(); // Fußzeile der Seite: nicht mehr „Mitschreiben erlaubt“
  }, [lost]); // eslint-disable-line react-hooks/exhaustive-deps
  const onEditor = useCallback((e: Editor | null) => {
    editor.current = e;
  }, []);
  const noop = useMemo(() => () => {}, []);
  async function copy() {
    const text = editor.current?.getText({ blockSeparator: '\n\n' }) ?? '';
    if (await copyText(text)) setCopied(true);
    // ohne Zwischenablage-Recht: Text markieren, dann kann man selbst kopieren
    else editor.current?.commands.selectAll();
  }
  if (!session || !snap) return null;
  return (
    <div className="space-y-2">
      {lost ? (
        <div role="alert" className="space-y-2 rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
          <p className="font-medium">{t('share.editEnded')}</p>
          <p>{snap.error}</p>
          <p>{t('share.editEndedHint')}</p>
          <Button onClick={() => void copy()}>{copied ? t('share.textCopied') : t('share.copyText')}</Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500" role="status">
          <span>{t('share.editingAs', { name })}</span>
          <button type="button" onClick={onRename} className="underline hover:text-zinc-700 dark:hover:text-zinc-300">
            {t('share.changeName')}
          </button>
          <span className="flex-1" />
          {others.length > 0 && <span>{`${t('docs.coEditing')} ${others.map((o) => o.name).join(', ')}`}</span>}
          <span>{snap.state === 'offline' ? t('share.offline') : snap.saved ? t('common.saved') : t('common.saving')}</span>
        </div>
      )}
      {snap.ready && (
        <div className="rounded-2xl bg-white px-4 shadow-sm dark:bg-zinc-900">
          <PageEditor key={snap.generation} session={session} generation={snap.generation} user={user} pageId={pageId} projectId="" tasks={[]} onEditor={onEditor} onComment={noop} onThread={noop} limited readOnly={lost} />
        </div>
      )}
    </div>
  );
}
