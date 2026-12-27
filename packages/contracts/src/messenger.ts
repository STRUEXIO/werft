import type { AgentProvider } from './agents.js';
import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import type { AssistantSourceDto } from './ai.js';

export const CHAT_STATUSES = ['available', 'busy', 'away', 'offline'] as const;
export type ChatStatus = typeof CHAT_STATUSES[number];
export type ChatContactScope = 'default' | 'workspace' | 'selected' | 'none';
export interface ChatContactDto { id: string; name: string; image: string | null; kind: 'member' | 'guest' | 'link_guest'; status: ChatStatus; active: boolean }
export interface ChatAccessDto { workspaceId: string; userId: string; mode: ChatContactScope; userIds: string[]; teamIds: string[]; version: number }
export interface MessengerFileDto { id: string; name: string; mime: string; size: number; createdAt: string }
export interface GroupAgentDto {
  provider?: AgentProvider | null;
  id: string; name: string; project: string; role: string; online: boolean; remaining: number | null;
}
export interface MessengerMessageDto {
  agentName?: string;
  agentState?: 'queued' | 'running' | 'answered' | 'failed';
  id: string; conversationId: string; seq: number; authorId: string | null; body: string;
  replyTo: { id: string; authorId: string | null; body: string } | null;
  files: MessengerFileDto[]; reactions: { emoji: string; userIds: string[] }[];
  createdAt: string; editedAt: string | null; deleted: boolean; version: number;
  /** ADR 0323: answer of the AI assistant to „@KI“ – with sources every participant may see, and who asked */
  bot?: 'assistant'; sources?: AssistantSourceDto[]; askedBy?: string | null;
}
export interface ConversationDto {
  id: string; workspaceId: string; workspaceName: string; kind: 'direct' | 'group'; name: string;
  participants: ChatContactDto[]; ownerId: string | null; unread: number; lastSeq: number;
  lastMessage: { body: string; authorId: string | null; at: string; bot?: boolean; agentName?: string } | null;
  pinned: boolean; muted: boolean; archived: boolean; canSend: boolean; version: number;
  /** ADR 0364: where the others have read – only if you share your own read confirmations, and only from people who share them */
  reads?: { userId: string; seq: number }[];
}
export interface ProjectChatDto { id: string; workspaceId: string; name: string; color: string | null; unread: number; lastAt: string | null }
export interface MessengerInboxDto {
  conversations: ConversationDto[]; projects: ProjectChatDto[];
  workspaces: { id: string; name: string }[];
  /** `receipts` (ADR 0364): Read status and "writes..." share (and see) */
  status: { status: ChatStatus; version: number; receipts: boolean };
}
export interface ChatAccessOptionsDto { settings: ChatAccessDto; people: { id: string; name: string; kind: string }[]; teams: { id: string; name: string }[] }
const personId = /* @__PURE__ */ (() => z.string().min(1).max(100))();
export const chatAccessInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf({
  mode: z.enum(['default', 'workspace', 'selected', 'none']), userIds: z.array(personId).max(500), teamIds: z.array(uuidSchema).max(100),
}) }))();
export const chatReceiptsInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), receipts: z.boolean() }))();
export const chatStatusInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), status: z.enum(CHAT_STATUSES) }))();
export const conversationInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, id: uuidSchema, workspaceId: uuidSchema, kind: z.enum(['direct', 'group']), name: z.string().trim().max(120).optional(), userIds: z.array(personId).min(1).max(49) }))();
export const conversationPatch = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf({ name: z.string().trim().min(1).max(120), userIds: z.array(personId).min(1).max(50) }) }))();
export const conversationPrefs = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, patch: patchOf({ pinned: z.boolean(), muted: z.boolean(), archived: z.boolean() }) }))();
export const messengerMessageInput = /* @__PURE__ */ (() => z.object({
  agent: z.union([
    z.strictObject({ id: uuidSchema, groupVersion: z.number().int().positive(), allowCodex: z.literal(true) }),
    z.strictObject({ id: uuidSchema, groupVersion: z.number().int().positive(), target: z.string().regex(/^[0-9a-f]{64}$/) }),
  ]).optional(),
  opId: opIdSchema, id: uuidSchema, body: z.string().trim().max(10000), replyToId: uuidSchema.nullable().optional(), attachmentIds: z.array(uuidSchema).max(30).default([]) }))();
export const messengerEditInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, expectedVersion: z.number().int().positive(), body: z.string().trim().max(10000) }))();
export const messengerReadInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, seq: z.number().int().nonnegative() }))();
export const messengerReactionInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, emoji: z.enum(['👍', '❤️', '🎉', '😊', '👀', '✅']), on: z.boolean() }))();
export const messengerCaptureInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, id: uuidSchema, projectId: uuidSchema, kind: z.enum(['task', 'journal']), title: z.string().trim().min(1).max(240), body: z.string().max(10000), listId: uuidSchema.optional(), areaId: uuidSchema.nullable().default(null), occurredOn: z.iso.date() }))();
