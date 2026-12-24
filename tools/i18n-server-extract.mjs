#!/usr/bin/env node
/**
 * Collects the user-facing German source texts of the server (gettext style: the German text is the message id).
 * Template literals become patterns with numbered placeholders: `Höchstens ${n} Punkte` → "Höchstens {0} Punkte".
 * String branches inside placeholders (`${n === 1 ? 'eine Person' : `${n} Personen`}`) are collected as fragments,
 * because the runtime translates captured placeholder values as well.
 *
 *   node tools/i18n-server-extract.mjs            → prints JSON array of message ids
 *   node tools/i18n-server-extract.mjs --missing  → only ids without English entry (exit 1 if any)
 *
 * Collected: first argument of badRequest/forbidden/notFound/unprocessable, third of `new AppError`, strings in their
 * fieldErrors arrays, `tr(lang, '…')`/`trs('…')` calls, and zod messages in packages/contracts.
 */
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const require = createRequire(join(root, 'apps/server/package.json'));
const ts = require('typescript');

const ERROR_FNS = new Set(['badRequest', 'forbidden', 'notFound', 'unprocessable']);
const TR_FNS = new Set(['tr', 'trs', 't']);
const ZOD_FNS = new Set(['email', 'refine', 'regex', 'min', 'max', 'url', 'length', 'superRefine']);
const SKIP_DIRS = new Set(['node_modules', 'dist', 'blueprints']);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (SKIP_DIRS.has(name)) continue;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts') && !p.endsWith('.test.ts') && !p.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

const ids = new Map(); // id -> first location
const add = (id, where) => {
  if (!id || !/[A-Za-zÄÖÜäöüß]/.test(id)) return;
  if (!ids.has(id)) ids.set(id, where);
};

/** Text of a string-ish node; template expressions become {0},{1}…, their branches are collected as fragments */
function textOf(node, where) {
  if (ts.isParenthesizedExpression(node)) return textOf(node.expression, where);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    let s = node.head.text;
    node.templateSpans.forEach((span, i) => {
      fragments(span.expression, where);
      s += `{${i}}` + span.literal.text;
    });
    return s;
  }
  if (ts.isConditionalExpression(node)) {
    fragments(node, where);
    return null;
  }
  // 'Hallo ' + u.name + ',' → "Hallo {0},"
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const parts = [];
    const flat = (n) => (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken ? (flat(n.left), flat(n.right)) : parts.push(n));
    flat(node);
    if (!parts.some((p) => ts.isStringLiteral(p) || ts.isNoSubstitutionTemplateLiteral(p) || ts.isTemplateExpression(p))) return null;
    let s = '', i = 0;
    for (const p of parts) {
      const t = ts.isStringLiteral(p) || ts.isNoSubstitutionTemplateLiteral(p) ? p.text : ts.isTemplateExpression(p) ? textOf(p, where) : null;
      if (t !== null && !ts.isTemplateExpression(p)) s += t;
      else if (t !== null) s += t.replace(/\{(\d+)\}/g, () => `{${i++}}`);
      else { fragments(p, where); s += `{${i++}}`; }
    }
    return s;
  }
  return null;
}

/** Mail texts: subject, heading, note, button label, every line, fact labels */
function mailStrings(obj, where) {
  for (const p of obj.properties) {
    if (!ts.isPropertyAssignment(p)) continue;
    const key = p.name.getText();
    const init = p.initializer;
    if (['subject', 'heading', 'note'].includes(key)) { const t = textOf(init, where); if (t) add(t, where); fragments(init, where); }
    if (key === 'lines' && ts.isArrayLiteralExpression(init)) init.elements.forEach((e) => { const t = textOf(e, where); if (t) add(t, where); else fragments(e, where); });
    if (key === 'button' && ts.isObjectLiteralExpression(init)) mailStrings(init, where);
    if (key === 'label') { const t = textOf(init, where); if (t) add(t, where); }
    if (key === 'facts' && ts.isArrayLiteralExpression(init)) init.elements.forEach((e) => { if (ts.isArrayLiteralExpression(e) && e.elements[0]) { const t = textOf(e.elements[0], where); if (t) add(t, where); } });
  }
}

/** Collect string branches of conditionals (and nested templates) as their own ids */
function fragments(expr, where) {
  if (ts.isParenthesizedExpression(expr)) return fragments(expr.expression, where);
  if (ts.isConditionalExpression(expr)) {
    for (const b of [expr.whenTrue, expr.whenFalse]) {
      const t = textOf(b, where);
      if (t) add(t, where);
    }
  }
}

function fieldErrorStrings(obj, where) {
  const visit = (n) => {
    if (ts.isArrayLiteralExpression(n)) n.elements.forEach((e) => { const t = textOf(e, where); if (t) add(t, where); });
    ts.forEachChild(n, visit);
  };
  visit(obj);
}

function scan(file, { zod }) {
  const src = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const rel = relative(root, file);
  const visit = (node) => {
    // errors[f.key] = ['Bitte ausfüllen.'] – field errors collected before throwing
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isElementAccessExpression(node.left) && /errors$/i.test(node.left.expression.getText()) && ts.isArrayLiteralExpression(node.right)) {
      const where = `${rel}:${src.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
      node.right.elements.forEach((e) => { const t = textOf(e, where); if (t) add(t, where); });
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
      const args = node.arguments ?? [];
      const where = `${rel}:${src.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
      if (ts.isCallExpression(node) && ERROR_FNS.has(name) && args[0]) {
        const t = textOf(args[0], where);
        if (t) add(t, where);
        if (args[1]) fieldErrorStrings(args[1], where);
      }
      if (ts.isNewExpression(node) && name === 'AppError' && args[2]) {
        const t = textOf(args[2], where);
        if (t) add(t, where);
        if (args[3]) fieldErrorStrings(args[3], where);
      }
      if (ts.isCallExpression(node) && name === 'enqueueMail' && args[1] && ts.isObjectLiteralExpression(args[1])) mailStrings(args[1], where);
      if (ts.isCallExpression(node) && TR_FNS.has(name)) {
        const a = name === 'tr' ? args[1] : args[0];
        if (name === 't' && !ts.isIdentifier(callee)) { ts.forEachChild(node, visit); return; }
        if (a) { const t = textOf(a, where); if (t) add(t, where); }
      }
      if (zod && ts.isCallExpression(node) && ZOD_FNS.has(name)) {
        for (const a of args) {
          const t = ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a) ? a.text : null;
          if (t && /[a-zäöüß]/.test(t) && / /.test(t + ' ') && !/^[\^\\]/.test(t)) add(t, where);
          if (ts.isObjectLiteralExpression(a)) for (const p of a.properties) if (ts.isPropertyAssignment(p) && p.name.getText() === 'message') { const m = textOf(p.initializer, where); if (m) add(m, where); }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
}

for (const f of walk(join(root, 'apps/server/src'))) scan(f, { zod: false });
for (const f of walk(join(root, 'packages/contracts/src'))) scan(f, { zod: true });

const all = [...ids.keys()].sort();
if (process.argv.includes('--missing')) {
  const catalog = readFileSync(join(root, 'apps/server/src/platform/i18n/en.ts'), 'utf8');
  const have = new Set([...catalog.matchAll(/^ {2}("(?:[^"\\]|\\.)*"):/gm)].map((m) => JSON.parse(m[1])));
  const missing = all.filter((id) => !have.has(id));
  if (process.argv.includes('--where')) for (const id of missing) console.log(`${ids.get(id)}\t${id}`);
  else console.log(JSON.stringify(missing, null, 1));
  process.exit(missing.length ? 1 : 0);
}
console.log(JSON.stringify(all, null, 1));
