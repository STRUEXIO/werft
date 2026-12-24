// Created with tools/generate-symbols.mjs from lucide-react 0.545.0.
import { lazy, Suspense } from 'react';
import type { SymbolId } from '@werft/domain';
const common = new Set(["circle","circle-dot","circle-check","clock","hourglass","play","pause","flag","star","heart","zap","target","rocket","inbox","archive","folder","briefcase","building","home","users","user","message-circle","mail","phone","calendar","clipboard","list-checks","file-text","book-open","graduation-cap","lightbulb","pencil","palette","image","camera","music","video","code","bug","wrench","settings","shield-check","lock","globe","map-pin","truck","package","shopping-cart","house"]);
const glyphs = {
  'common': lazy(() => import('./symbols/common.js')),
  'a': lazy(() => import('./symbols/a.js')),
  'b': lazy(() => import('./symbols/b.js')),
  'c': lazy(() => import('./symbols/c.js')),
  'd': lazy(() => import('./symbols/d.js')),
  'e': lazy(() => import('./symbols/e.js')),
  'f': lazy(() => import('./symbols/f.js')),
  'g': lazy(() => import('./symbols/g.js')),
  'h': lazy(() => import('./symbols/h.js')),
  'i': lazy(() => import('./symbols/i.js')),
  'j': lazy(() => import('./symbols/j.js')),
  'k': lazy(() => import('./symbols/k.js')),
  'l': lazy(() => import('./symbols/l.js')),
  'm': lazy(() => import('./symbols/m.js')),
  'n': lazy(() => import('./symbols/n.js')),
  'o': lazy(() => import('./symbols/o.js')),
  'p': lazy(() => import('./symbols/p.js')),
  'q': lazy(() => import('./symbols/q.js')),
  'r': lazy(() => import('./symbols/r.js')),
  's': lazy(() => import('./symbols/s.js')),
  't': lazy(() => import('./symbols/t.js')),
  'u': lazy(() => import('./symbols/u.js')),
  'v': lazy(() => import('./symbols/v.js')),
  'w': lazy(() => import('./symbols/w.js')),
  'x': lazy(() => import('./symbols/x.js')),
  'y': lazy(() => import('./symbols/y.js')),
  'z': lazy(() => import('./symbols/z.js')),
};
export function SymbolIcon({name}: {name?: SymbolId | null}) {
  const fallback = <span className="inline-block size-3 shrink-0 rounded-full border-2 border-current" aria-hidden />;
  if (!name) return fallback;
  const Glyph = glyphs[(common.has(name) ? 'common' : name[0]) as keyof typeof glyphs];
  return Glyph ? <Suspense fallback={fallback}><Glyph name={name} /></Suspense> : fallback;
}
