import { diffLines } from '../../ui/diffLines.js';

// Keep spacing and punctuation so either input can be reconstructed exactly.
const tokens = (text: string) => text.match(/[\p{L}\p{M}\p{N}_]+|\s+|[^\s\p{L}\p{M}\p{N}_]+/gu) ?? [];

export function agentDiff(before: string, after: string) {
  const groups: ReturnType<typeof diffLines> = [];
  for (const part of diffLines(tokens(before), tokens(after))) {
    const last = groups.at(-1);
    if (last?.kind === part.kind) last.text += part.text;
    else groups.push(part);
  }
  return groups;
}
