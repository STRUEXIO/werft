#!/usr/bin/env node
/**
 * ADR 0272: machine-checked coding rules. Each rule names the ADR or CLAUDE.md rule it enforces, the files it
 * applies to and the only places allowed to break it (the helper that implements the rule). Comments are ignored.
 * Runs in `pnpm check`, in the Docker build and in CI; no dependencies beyond Node.
 *
 *   node tools/check-rules.mjs          check, exit 1 on violations
 *   node tools/check-rules.mjs --list   print the rules
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');

/** @type {{ id: string; why: string; roots: string[]; pattern: RegExp; allow?: string[]; ext?: RegExp }[]} */
const RULES = [
  {
    id: 'expand-only-migrations',
    why: 'ADR 0283: rolling updates – a migration only adds (tables, nullable columns, indexes). Removing, renaming or tightening columns comes in a later release when no running process uses them; then list that file here.',
    roots: ['apps/server/drizzle'],
    ext: /\.sql$/,
    pattern: /\b(DROP\s+TABLE|DROP\s+COLUMN|RENAME\s+(COLUMN|TO)|SET\s+NOT\s+NULL)\b/i,
    allow: ['apps/server/drizzle/0021_schluessel_ansichten.sql'],
  },
  {
    id: 'no-direct-clipboard',
    why: 'ADR 0251: copy only via copyText from platform/clipboard (fallback for iOS/Android).',
    roots: ['apps/web/src'],
    pattern: /\bnavigator\s*\.\s*clipboard\b/,
    allow: ['apps/web/src/platform/clipboard.ts'],
  },
  {
    id: 'no-pointer-sensor',
    why: 'CLAUDE.md: drag with useDragSensors() (MouseSensor + TouchSensor); PointerSensor collides with scrolling on phones.',
    roots: ['apps/web/src'],
    pattern: /\bPointerSensor\b/,
  },
  {
    id: 'no-show-picker',
    why: 'ADR 0249: every date input gets ui/DatePopover automatically – never call showPicker().',
    roots: ['apps/web/src'],
    pattern: /\.showPicker\s*\(/,
    allow: ['apps/web/src/ui/DatePopover.tsx'],
  },
  {
    id: 'no-fixed-locale',
    why: "CLAUDE.md: never hard-code 'de-DE' in Intl/toLocale… – use locale from i18n/index.ts.",
    roots: ['apps/web/src'],
    pattern: /['"`]de-DE['"`]/,
    allow: ['apps/web/src/i18n/'],
  },
  {
    id: 'no-browser-random-uuid',
    why: 'CLAUDE.md: crypto.randomUUID exists only on https/localhost – use newOpId().',
    roots: ['apps/web/src'],
    pattern: /\bcrypto\s*\.\s*randomUUID\b/,
    allow: ['apps/web/src/platform/api.ts'],
  },
  {
    id: 'no-zod-partial',
    why: 'CLAUDE.md: PATCH schemas only with patchOf(...) from contracts/common.ts, never .partial().',
    roots: ['packages/contracts/src'],
    pattern: /\.partial\s*\(/,
  },
  {
    id: 'no-chart-library',
    why: 'ADR 0245: charts only from ui/charts.tsx, no chart library (startup bundle).',
    roots: ['apps/web/src'],
    pattern: /from\s+['"](recharts|chart\.js|react-chartjs-2|apexcharts|react-apexcharts|echarts|victory|@nivo\/[^'"]+)['"]/,
  },
  {
    id: 'no-direct-file-path',
    why: 'ADR 0276: stored files only through platform/files.ts (volume or S3) – never paths under WERFT_DATA_DIR/files.',
    roots: ['apps/server/src'],
    pattern: /dataDir\s*,\s*['"]files['"]|\blocalPath\s*\(/,
    allow: ['apps/server/src/platform/files.ts'],
  },
  {
    id: 'no-raw-ip-check',
    why: 'ADR 0271: outgoing connections to addresses people enter are checked only by platform/egress.publicAddress.',
    roots: ['apps/server/src'],
    pattern: /\b(169\s*&&|a\s*===\s*10\b|\/\^f\[cd\]\/|ipaddr\s*\.\s*process\s*\()/,
    allow: ['apps/server/src/platform/egress.ts'],
  },
];

const SOURCE = /\.(ts|tsx|mts|js|mjs)$/;
const SKIP_DIR = new Set(['node_modules', 'dist', 'build', 'coverage']);
const TEST = /\.(test|spec)\.(ts|tsx|js|mjs)$/;

function* files(dir, ext = SOURCE) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (SKIP_DIR.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* files(full, ext);
    else if (ext.test(name) && !TEST.test(name)) yield full;
  }
}

/** Blank out comments (keeping line numbers); strings stay, so string patterns like 'de-DE' still match. */
function stripComments(text) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < text.length) {
    const c = text[i];
    const n = text[i + 1];
    if (quote) {
      out += c;
      if (c === '\\') {
        out += n ?? '';
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i++;
    } else if (c === '/' && n === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && n === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
    } else {
      if (c === '"' || c === "'" || c === '`') quote = c;
      out += c;
      i++;
    }
  }
  return out;
}

if (process.argv.includes('--list')) {
  for (const r of RULES) console.log(`${r.id}\n  ${r.why}\n  in ${r.roots.join(', ')}${r.allow ? `; allowed in ${r.allow.join(', ')}` : ''}`);
  process.exit(0);
}

const violations = [];
for (const rule of RULES) {
  for (const base of rule.roots) {
    for (const file of files(join(root, base), rule.ext)) {
      const rel = relative(root, file).split(sep).join('/');
      if (rule.allow?.some((a) => (a.endsWith('/') ? rel.startsWith(a) : rel === a))) continue;
      const lines = stripComments(readFileSync(file, 'utf8')).split('\n');
      lines.forEach((line, idx) => {
        if (rule.pattern.test(line)) violations.push(`${rel}:${idx + 1}  [${rule.id}] ${rule.why}`);
      });
    }
  }
}

if (violations.length) {
  console.error(`Rule check failed (${violations.length}):\n${violations.join('\n')}`);
  process.exit(1);
}
console.log(`Rule check passed (${RULES.length} rules).`);
