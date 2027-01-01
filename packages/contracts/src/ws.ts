import type { CollabClientMessage, CollabServerMessage } from './docs.js';
import type { EventDto, Scope } from './events.js';

/** Messages from the browser to the server via the one WebSocket connection */
export type ClientMessage =
  | { type: 'ping' }
  /** Subscribe to stream; `after` = last known seq (snapshot cursor), missed is delivered */
  | { type: 'subscribe'; scope: Scope; after: number; taskBatches?: boolean }
  | { type: 'unsubscribe'; scope: Scope }
  /** Presence (P9): I am in this project (zero = nowhere) and have this task open if necessary */
  | { type: 'presence'; projectId: string | null; taskId: string | null }
  /** ADR 0364: I am writing in this chat (diluted; fleeting, nothing is saved) */
  | { type: 'chat-typing'; conversationId: string }
  | CollabClientMessage;

/** Who is currently in the project (one person, even with several tabs, appears once) */
export interface PresenceDto {
  userId: string;
  name: string;
  taskIds: string[];
}

/** Messages from the server to the browser */
export type ServerMessage =
  | { type: 'pong' }
  /** ADR 0364: someone is writing in a chat where I am a member */
  | { type: 'chat-typing'; conversationId: string; userId: string }
  | { type: 'event'; event: EventDto }
  | { type: 'task-batch'; items: { type: 'event'; event: EventDto }[] }
  | { type: 'subscribed'; scope: Scope; lastSeq: number }
  /** Cursor to old or gap: Reload stand and subscribe again */
  | { type: 'resync'; scope: Scope }
  /** Access withdrawn: subscription terminated, client clears cache and local data of the stream */
  | { type: 'revoked'; scope: Scope }
  /** Personal note that your own workspace list has changed */
  | { type: 'me-changed' }
  /** New or read notifications of the registered person (package P6) */
  | { type: 'inbox' }
  /** Presence of a subscribed project (P9) – not in the event log, only to subscribers */
  | { type: 'presence'; projectId: string; people: PresenceDto[] }
  | CollabServerMessage
  | { type: 'error'; message: string };
