import type { WSContext } from 'hono/ws';
import { linkEditorName, type ClientMessage, type ServerMessage } from '@werft/contracts';
import * as rooms from '../docs/rooms.js';
import { linkAccess, recordEditor } from './service.js';

/**
 * P22: Co-writing via a sharing link (ADR 0025). A separate WebSocket connection per tab, without account: the
 * link (and if applicable the password ID) is the access, the specified name the assignment ("name (via
 * link)").
 */
const MAX_PER_10S = 300;

function send(ws: WSContext, msg: ServerMessage) {
  try {
    ws.send(JSON.stringify(msg));
  } catch {
    /* Connection already to */
  }
}

export function linkCollabHandlers(token: string, pass: string | undefined, rawName: string | undefined, origin: string | undefined, publicUrl: string) {
  let peer: rooms.Peer | null = null;
  let pageId: string | null = null;
  let window = { start: Date.now(), n: 0 };
  return {
    async onOpen(_evt: Event, ws: WSContext) {
      const name = linkEditorName.safeParse(rawName ?? '');
      // Only from your own surface (no foreign page writing on behalf of others)
      if (!name.success || (origin && origin !== new URL(publicUrl).origin)) {
        send(ws, { type: 'error', message: 'Ungültige Anfrage' });
        return ws.close(4400, 'bad request');
      }
      peer = { userId: `~${name.data}`, send: (m) => send(ws, m), link: { token, pass, name: name.data, shareId: '' } };
    },
    async onMessage(evt: MessageEvent, ws: WSContext) {
      if (!peer) return;
      // Brake against floods (a human does not type 30 changes per second)
      if (Date.now() - window.start > 10_000) window = { start: Date.now(), n: 0 };
      if (++window.n > MAX_PER_10S) {
        send(ws, { type: 'error', message: 'Zu viele Änderungen – bitte kurz warten.' });
        return ws.close(4429, 'rate limited');
      }
      let msg: ClientMessage;
      try {
        msg = JSON.parse(String(evt.data)) as ClientMessage;
      } catch {
        return;
      }
      if (msg.type === 'ping') return send(ws, { type: 'pong' });
      if (!msg.type.startsWith('y-') || !('pageId' in msg) || typeof msg.pageId !== 'string') return;
      if (msg.type === 'y-join') {
        const may = await linkAccess(token, pass, msg.pageId);
        if (!may) return send(ws, { type: 'y-error', pageId: msg.pageId, message: 'Dieser Link gilt nicht (mehr).', fatal: true });
        if (pageId && pageId !== msg.pageId) return; // Exactly one side for each connection
        if (!pageId) await recordEditor(may.shareId, peer.link!.name);
        peer.link!.shareId = may.shareId;
        const docId = typeof msg.docId === 'string' && /^[0-9a-f-]{36}$/.test(msg.docId) ? msg.docId : null;
        if (await rooms.join(peer, msg.pageId, docId, typeof msg.sv === 'string' ? msg.sv : null)) pageId = msg.pageId;
        return;
      }
      if (msg.pageId !== pageId) return;
      switch (msg.type) {
        case 'y-update':
          if (typeof msg.update === 'string') await rooms.update(peer, pageId, msg.update, Number(msg.seq));
          return;
        case 'y-awareness':
          if (typeof msg.update === 'string') rooms.awareness(peer, pageId, msg.update);
          return;
        case 'y-flush':
          return rooms.flush(peer, pageId);
        case 'y-leave':
          rooms.leave(peer, pageId);
          pageId = null;
          return;
      }
    },
    onClose() {
      if (peer && pageId) rooms.leave(peer, pageId);
      pageId = null;
    },
  };
}
