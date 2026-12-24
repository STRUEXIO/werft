import type { CollabClientMessage, CollabServerMessage } from './docs.js';
import type { EventDto, Scope } from './events.js';

/** Nachrichten vom Browser an den Server über die eine WebSocket-Verbindung */
export type ClientMessage =
  | { type: 'ping' }
  /** Strom abonnieren; `after` = letzte bekannte seq (Snapshot-Cursor), Verpasstes wird nachgeliefert */
  | { type: 'subscribe'; scope: Scope; after: number }
  | { type: 'unsubscribe'; scope: Scope }
  /** Präsenz (P9): ich bin in diesem Projekt (null = nirgends) und habe ggf. diese Aufgabe offen */
  | { type: 'presence'; projectId: string | null; taskId: string | null }
  /** ADR 0364: ich schreibe gerade in diesem Chat (gedrosselt; flüchtig, nichts wird gespeichert) */
  | { type: 'chat-typing'; conversationId: string }
  | CollabClientMessage;

/** Wer gerade im Projekt ist (eine Person, auch mit mehreren Tabs, erscheint einmal) */
export interface PresenceDto {
  userId: string;
  name: string;
  taskIds: string[];
}

/** Nachrichten vom Server an den Browser */
export type ServerMessage =
  | { type: 'pong' }
  /** ADR 0364: jemand schreibt gerade in einem Chat, in dem ich Mitglied bin */
  | { type: 'chat-typing'; conversationId: string; userId: string }
  | { type: 'event'; event: EventDto }
  | { type: 'subscribed'; scope: Scope; lastSeq: number }
  /** Cursor zu alt oder Lücke: Stand neu laden und erneut abonnieren */
  | { type: 'resync'; scope: Scope }
  /** Zugriff entzogen: Abo beendet, Client räumt Cache und lokale Daten des Stroms */
  | { type: 'revoked'; scope: Scope }
  /** Persönlicher Hinweis, dass sich die eigene Workspace-Liste geändert hat */
  | { type: 'me-changed' }
  /** Neue oder gelesene Benachrichtigungen der angemeldeten Person (Paket P6) */
  | { type: 'inbox' }
  /** Präsenz eines abonnierten Projekts (P9) – nicht im Ereignisprotokoll, nur an Abonnenten */
  | { type: 'presence'; projectId: string; people: PresenceDto[] }
  | CollabServerMessage
  | { type: 'error'; message: string };
