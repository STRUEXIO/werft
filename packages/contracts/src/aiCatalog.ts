/*
 * ADR 0331: kleine Übersicht bekannter Modelle – Klasse, Listenpreis und wofür sie in Werft taugen. Nur ein Hinweis
 * für die Auswahl in der Verwaltung, keine Abrechnung. Preise: Standard-API, USD je 1 Mio. Tokens, Stand 11.12.2026.
 * Unbekannte Namen (z. B. lokale Modelle) werden nur grob nach dem Namen eingeordnet.
 */
import type { AiUse } from './ai.js';

export type AiTier = 'small' | 'medium' | 'strong' | 'top';
export interface AiModelInfo {
  tier: AiTier | null;
  /** USD je 1 Mio. Tokens Eingabe/Ausgabe, nur bei bekannten Modellen */
  price: { input: number; output: number } | null;
  /** aus dem Katalog (true) oder nur nach dem Namen geschätzt (false) */
  known: boolean;
  /** Funktionsgruppen, für die das Modell gut passt */
  uses: AiUse[];
}

interface Entry {
  match: RegExp;
  tier: AiTier;
  price: { input: number; output: number };
}

/** Reihenfolge zählt: genauere Namen zuerst */
export const AI_CATALOG: readonly (Entry & { example: string })[] = [
  { example: 'gpt-6-astra', match: /^gpt-6(\.\d+)?-astra/, tier: 'top', price: { input: 10, output: 50 } },
  { example: 'gpt-6.1-sol', match: /^gpt-6(\.\d+)?-sol/, tier: 'strong', price: { input: 2, output: 10 } },
  { example: 'gpt-6.1-terra', match: /^gpt-6(\.\d+)?-terra/, tier: 'medium', price: { input: 1, output: 5 } },
  { example: 'gpt-6-luna', match: /^gpt-6(\.\d+)?-luna/, tier: 'small', price: { input: 0.1, output: 0.5 } },
  { example: 'claude-fable-5-2', match: /^claude-fable/, tier: 'top', price: { input: 10, output: 50 } },
  { example: 'claude-opus-5-5', match: /^claude-opus-5/, tier: 'strong', price: { input: 4, output: 20 } },
  { example: 'claude-sonnet-5-5', match: /^claude-sonnet-5/, tier: 'medium', price: { input: 2, output: 10 } },
  { example: 'claude-haiku-5-5', match: /^claude-haiku-5/, tier: 'small', price: { input: 0.1, output: 0.5 } },
];

/** Welche Klasse für welche Funktionsgruppe reicht – Empfehlung, keine Regel */
export const AI_USE_TIER: Record<AiUse, AiTier> = { assistant: 'medium', reading: 'medium', writing: 'medium', planning: 'strong', routine: 'small' };

const USES_BY_TIER: Record<AiTier, AiUse[]> = {
  small: ['routine'],
  medium: ['assistant', 'reading', 'writing', 'routine'],
  strong: ['planning', 'assistant', 'reading', 'writing'],
  top: ['planning'],
};

function guessTier(id: string): AiTier | null {
  const n = id.toLowerCase();
  if (/astra|fable|mythos|-pro\b|ultra/.test(n)) return 'top';
  if (/luna|haiku|mini|nano|small|lite|flash|tiny|[^\d](1|2|3|4|7|8)b\b/.test(n)) return 'small';
  if (/\bsol\b|-sol|opus|large|70b|72b/.test(n)) return 'strong';
  if (/terra|sonnet|medium|14b|32b/.test(n)) return 'medium';
  return null;
}

export function modelInfo(id: string): AiModelInfo {
  const hit = AI_CATALOG.find((e) => e.match.test(id.trim().toLowerCase()));
  if (hit) return { tier: hit.tier, price: hit.price, known: true, uses: USES_BY_TIER[hit.tier] };
  const tier = guessTier(id);
  return { tier, price: null, known: false, uses: tier ? USES_BY_TIER[tier] : [] };
}

/** Nur Modelle, die Text erzeugen (die Liste der Dienste enthält auch Einbettungen, Bild, Ton …) */
export const isChatModel = (id: string) => !/embed|whisper|tts|dall-e|image|moderation|transcribe|realtime|audio|search|sora|davinci|babbage|rerank|speech/i.test(id);

/** Sortierung für die Auswahl: bekannte zuerst (Spitze → klein), dann der Rest nach Name */
export function sortModels(ids: string[]): string[] {
  const order: Record<AiTier, number> = { top: 0, strong: 1, medium: 2, small: 3 };
  return [...new Set(ids)].sort((a, b) => {
    const x = modelInfo(a), y = modelInfo(b);
    if (x.known !== y.known) return x.known ? -1 : 1;
    const tx = x.tier ? order[x.tier] : 9, ty = y.tier ? order[y.tier] : 9;
    return tx - ty || a.localeCompare(b);
  });
}
