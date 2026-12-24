/** Vollständigen Katalog aus der installierten Lucide-Version erzeugen; keine fremden Symbole. */
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const kaba = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).name.includes('kaba');
const ui = resolve(root, kaba ? 'apps/web/src/components/ui' : 'apps/web/src/ui');
const domain = resolve(root, kaba ? 'packages/shared/src/symbols.ts' : 'packages/domain/src/symbols.ts');
const lib = resolve(root, 'apps/web/node_modules/lucide-react');
const version = JSON.parse(readFileSync(resolve(lib, 'package.json'), 'utf8')).version;
const popular = ['circle','circle-dot','circle-check','clock','hourglass','play','pause','flag','star','heart','zap','target','rocket','inbox','archive','folder','briefcase','building','home','users','user','message-circle','mail','phone','calendar','clipboard','list-checks','file-text','book-open','graduation-cap','lightbulb','pencil','palette','image','camera','music','video','code','bug','wrench','settings','shield-check','lock','globe','map-pin','truck','package','shopping-cart'];
const icons = new Map();
const aliases = {};
for (const file of readdirSync(resolve(lib, 'dist/esm/icons')).filter(f => f.endsWith('.js')).sort()) {
  const source = readFileSync(resolve(lib, 'dist/esm/icons', file), 'utf8');
  const id = file.slice(0, -3);
  const component = source.match(/const (\w+) = createLucideIcon\(/)?.[1];
  if (component) icons.set(id, component);
  else {
    const target = source.match(/export \{ default \} from '\.\/(.+)\.js'/)?.[1];
    if (target) aliases[id] = target;
  }
}
const canonical = id => aliases[id] ? canonical(aliases[id]) : id;
for (const id of popular) if (!icons.has(canonical(id))) throw Error(`Unbekanntes bestehendes Symbol: ${id}`);
const previous = JSON.parse(readFileSync(domain, 'utf8').match(/SYMBOL_IDS = (\[.*\]) as const/s)[1]);
for (const id of previous) if (!icons.has(canonical(id))) throw Error(`Bereits gespeicherte Kennung nicht mehr verfügbar: ${id}`);
const legacy = previous.filter(id => !icons.has(id));
const accepted = [...icons.keys(), ...legacy].sort();
const header = `// Erzeugt mit tools/generate-symbols.mjs aus lucide-react ${version}.\n`;
writeFileSync(domain, header + `export const SYMBOL_IDS = ${JSON.stringify(accepted)} as const;\nexport type SymbolId = (typeof SYMBOL_IDS)[number];\n`);
writeFileSync(resolve(ui, 'symbolData.ts'), header + `export const SYMBOL_COUNT = ${icons.size};\nexport const POPULAR_SYMBOLS = ${JSON.stringify([...new Set(popular.map(canonical))])} as const;\nexport const LEGACY_SYMBOLS: Record<string, string> = ${JSON.stringify(Object.fromEntries(legacy.map(id=>[id,canonical(id)])))};\n`);
const common = [...new Set([...popular, ...popular.map(canonical)])];
const groups = new Map([['common', common]]);
for (const id of accepted) if (!common.includes(id)) {
  const key = id[0];
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(id);
}
mkdirSync(resolve(ui, 'symbols'), {recursive:true});
for (const [group, ids] of groups) {
  const imports = [...new Set(ids.map(id=>icons.get(canonical(id))))];
  writeFileSync(resolve(ui, `symbols/${group}.tsx`), header + `import { ${imports.join(', ')} } from 'lucide-react';\nconst symbols = {\n${ids.map(id=>`  '${id}': ${icons.get(canonical(id))},`).join('\n')}\n};\nexport default function Glyph({name}: {name: string}) { const Icon = symbols[name as keyof typeof symbols]; return Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null; }\n`);
}
writeFileSync(resolve(ui, 'SymbolIcon.tsx'), header + `import { lazy, Suspense } from 'react';\nimport type { SymbolId } from '${kaba?'@kaba/shared':'@werft/domain'}';\nconst common = new Set(${JSON.stringify(common)});\nconst glyphs = {\n${[...groups.keys()].map(key=>`  '${key}': lazy(() => import('./symbols/${key}.js')),`).join('\n')}\n};\nexport function SymbolIcon({name}: {name?: SymbolId | null}) {\n  const fallback = <span className="inline-block size-3 shrink-0 rounded-full border-2 border-current" aria-hidden />;\n  if (!name) return fallback;\n  const Glyph = glyphs[(common.has(name) ? 'common' : name[0]) as keyof typeof glyphs];\n  return Glyph ? <Suspense fallback={fallback}><Glyph name={name} /></Suspense> : fallback;\n}\n`);
console.log(`${kaba?'KaBa':'Werft'}: ${icons.size} Lucide-Symbole, ${legacy.length} bestehende Alias-Kennung(en), ${groups.size} getrennte Grafikpakete.`);
