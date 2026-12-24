/*
 * F10 (ADR 0290): Microsoft Teams – messages in a channel via a Teams workflow ("When a Teams webhook request is
 * received" → post card to channel). No app registration needed; the project lead pastes the workflow address.
 *
 * Only meaningful moments are posted (created, assigned, completed, reopened, commented; approvals; new and cancelled
 * events) – never edits in between. A message carries the title, the acting person, assignees where relevant and a
 * link to Werft; never descriptions or comment texts. Events from areas that are not open to the whole project
 * (team-only, private) are never posted.
 */
import type { ActivityMeta } from '@werft/contracts';
import { config } from '../../app/config.js';

/** Hosts of Teams workflows (Power Automate) and the retired Office 365 connectors */
const TEAMS_HOSTS = [/\.logic\.azure\.com$/i, /\.powerplatform\.com$/i, /\.powerautomate\.com$/i, /\.webhook\.office\.com$/i];
/** F10 (ADR 0292): Google Chat incoming webhooks */
export const isGoogleChatUrl = (url: string) => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'chat.googleapis.com' && /^\/v1\/spaces\/[^/]+\/messages$/.test(u.pathname);
  } catch {
    return false;
  }
};
/** F10 (ADR 0293): Slack incoming webhooks */
export const isSlackUrl = (url: string) => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'hooks.slack.com' && /^\/(services|workflows|triggers)\//.test(u.pathname);
  } catch {
    return false;
  }
};
export const isTeamsUrl = (url: string) => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && TEAMS_HOSTS.some((r) => r.test(u.hostname));
  } catch {
    return false;
  }
};

/** Which activity of which event kind is posted, and into which group it falls */
const POSTED: Record<string, { group: 'tasks' | 'events' | 'approvals'; actions: ActivityMeta['action'][] }> = {
  'task.changed': { group: 'tasks', actions: ['created', 'assigned', 'completed', 'reopened'] },
  'comment.changed': { group: 'tasks', actions: ['commented'] },
  'approval.changed': { group: 'approvals', actions: ['approval-requested', 'approval-approved', 'approval-changes'] },
  'event.changed': { group: 'events', actions: ['event-created', 'event-cancelled'] },
};
export function teamsPosts(groups: readonly string[], type: string, meta: ActivityMeta | null): boolean {
  const p = POSTED[type];
  return !!p && !!meta?.action && groups.includes(p.group) && p.actions.includes(meta.action);
}

type Lang = 'de' | 'en';
const TEXT: Record<Lang, Record<string, string>> = {
  de: {
    created: '{actor} hat die Aufgabe „{title}“ angelegt',
    assigned: '{actor} hat „{title}“ {people} zugewiesen',
    unassigned: '{actor} hat die Zuständigkeit für „{title}“ geändert',
    completed: '{actor} hat „{title}“ erledigt',
    reopened: '{actor} hat „{title}“ wieder geöffnet',
    commented: '{actor} hat „{title}“ kommentiert',
    'approval-requested': '{actor} bittet um Freigabe: „{title}“',
    'approval-approved': '{actor} hat „{title}“ freigegeben',
    'approval-changes': '{actor} wünscht Änderungen an „{title}“',
    'event-created': '{actor} hat den Termin „{title}“ angelegt',
    'event-cancelled': '{actor} hat den Termin „{title}“ abgesagt',
    open: 'In Werft öffnen',
    ping: 'Werft ist mit diesem Kanal verbunden.',
    someone: 'Jemand',
    and: 'und',
  },
  en: {
    created: '{actor} created the task “{title}”',
    assigned: '{actor} assigned “{title}” to {people}',
    unassigned: '{actor} changed who is responsible for “{title}”',
    completed: '{actor} completed “{title}”',
    reopened: '{actor} reopened “{title}”',
    commented: '{actor} commented on “{title}”',
    'approval-requested': '{actor} asks for approval: “{title}”',
    'approval-approved': '{actor} approved “{title}”',
    'approval-changes': '{actor} asks for changes to “{title}”',
    'event-created': '{actor} created the event “{title}”',
    'event-cancelled': '{actor} cancelled the event “{title}”',
    open: 'Open in Werft',
    ping: 'Werft is connected to this channel.',
    someone: 'Someone',
    and: 'and',
  },
};

const fill = (s: string, v: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? '');
const list = (names: string[], lang: Lang) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} ${TEXT[lang].and} ${names.at(-1)}`);

function card(text: string, sub: string | null, link: string | null, lang: Lang) {
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            { type: 'TextBlock', text, wrap: true, weight: 'Bolder' },
            ...(sub ? [{ type: 'TextBlock', text: sub, wrap: true, isSubtle: true, spacing: 'Small' }] : []),
          ],
          ...(link ? { actions: [{ type: 'Action.OpenUrl', title: TEXT[lang].open, url: link }] } : {}),
        },
      },
    ],
  };
}

/** Escape what Adaptive Cards would read as Markdown (titles are free text) */
const plain = (s: string) => s.replace(/([\\*_[\]()#>`~|])/g, '\\$1').slice(0, 300);

export interface TeamsEvent {
  type: string;
  entityId: string | null;
  meta: ActivityMeta;
  actorName: string | null;
  projectId: string;
  projectName: string;
  /** names of added assignees (task.changed with action assigned) */
  added: string[];
}

/** Google Chat card (plain text in header and button – no Markdown) */
function chatCard(text: string, sub: string | null, link: string | null, lang: Lang) {
  return {
    text,
    cardsV2: [
      {
        cardId: 'werft',
        card: {
          header: { title: text.slice(0, 300), ...(sub ? { subtitle: sub.slice(0, 200) } : {}) },
          ...(link ? { sections: [{ widgets: [{ buttonList: { buttons: [{ text: TEXT[lang].open, onClick: { openLink: { url: link } } }] } }] }] } : {}),
        },
      },
    ],
  };
}
/** Slack Block Kit – plain text only (no mrkdwn), so titles need no escaping */
function slackBlocks(text: string, sub: string | null, link: string | null, lang: Lang) {
  return {
    text,
    blocks: [
      { type: 'section', text: { type: 'plain_text', text: text.slice(0, 3000), emoji: false } },
      ...(sub ? [{ type: 'context', elements: [{ type: 'plain_text', text: sub.slice(0, 300), emoji: false }] }] : []),
      ...(link ? [{ type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: TEXT[lang].open }, url: link }] }] : []),
    ],
  };
}
export type ChatFormat = 'teams' | 'gchat' | 'slack';
const render = (format: ChatFormat, text: string, sub: string | null, link: string | null, lang: Lang) =>
  format === 'gchat' ? chatCard(text, sub, link, lang) : format === 'slack' ? slackBlocks(text, sub, link, lang) : card(text, sub ? plain(sub) : null, link, lang);

export function teamsMessage(e: TeamsEvent, lang: Lang, format: ChatFormat = 'teams') {
  const T = TEXT[lang];
  const action = e.meta.action!;
  const esc = format === 'teams' ? plain : (x: string) => x.slice(0, 300);
  const vars = { actor: esc(e.actorName ?? T.someone ?? ''), title: esc(e.meta.title ?? e.meta.name ?? ''), people: esc(list(e.added, lang)) };
  const key = action === 'assigned' && !e.added.length ? 'unassigned' : action;
  const base = `${config.publicUrl}/p/${e.projectId}`;
  const link =
    e.type === 'event.changed' ? `${base}/termine?termin=${e.entityId}` : e.meta.taskId ? `${base}?aufgabe=${e.meta.taskId}` : e.type === 'approval.changed' ? `${base}/freigaben` : base;
  return render(format, fill(T[key] ?? key, vars), e.projectName, link, lang);
}

export const teamsPing = (projectName: string, projectId: string, lang: Lang, format: ChatFormat = 'teams') => render(format, TEXT[lang].ping ?? '', projectName, `${config.publicUrl}/p/${projectId}`, lang);
