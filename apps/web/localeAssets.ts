import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import type { Plugin } from 'vite';

/** Dictionaries are cacheable data, not executable code in every user's startup bundle. */
export function localeAssets(): Plugin {
  let building = false;
  const root = path.resolve(import.meta.dirname, 'src/i18n');
  function dictionary(language: 'de' | 'en') {
    const result: Record<string, string> = {};
    for (const part of [language, `${language}Lazy`]) {
      const file = path.join(root, `${part}.ts`);
      const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
      let found = false;
      function visit(node: ts.Node) {
        if (ts.isVariableDeclaration(node) && node.name.getText(ast) === part && node.initializer) {
          let value = node.initializer;
          while (ts.isAsExpression(value) || ts.isSatisfiesExpression(value) || ts.isParenthesizedExpression(value)) value = value.expression;
          if (!ts.isObjectLiteralExpression(value)) throw new Error(`Expected dictionary object: ${file}`);
          for (const property of value.properties) {
            if (!ts.isPropertyAssignment(property) || !ts.isStringLiteralLike(property.name) || !ts.isStringLiteralLike(property.initializer)) throw new Error(`Expected literal translation: ${file}`);
            result[property.name.text] = property.initializer.text;
          }
          found = true;
        }
        ts.forEachChild(node, visit);
      }
      visit(ast);
      if (!found) throw new Error(`Missing dictionary: ${file}`);
    }
    return JSON.stringify(result);
  }
  return {
    name: 'werft-locale-assets',
    configResolved(config) { building = config.command === 'build'; },
    resolveId(id) { if (/^virtual:werft-locale-(de|en)$/.test(id)) return `\0${id}`; },
    load(id) {
      const match = /^\0virtual:werft-locale-(de|en)$/.exec(id);
      if (!match) return;
      const language = match[1] as 'de' | 'en';
      if (!building) return `export default ${JSON.stringify(`/@werft/locale-${language}.json`)};`;
      const reference = this.emitFile({ type: 'asset', name: `locale-${language}.json`, source: dictionary(language) });
      return `export default import.meta.ROLLUP_FILE_URL_${reference};`;
    },
    // Name the dictionaries in the page, so that theme-boot.js and sw.js can load them early
    transformIndexHtml: {
      order: 'post',
      handler(html, context) {
        if (!context.bundle) return html;
        const attributes = Object.keys(context.bundle).flatMap((file) => {
          const language = /(?:^|\/)locale-(de|en)-[^/]+\.json$/.exec(file)?.[1];
          return language ? [`data-${language}="/${file}"`] : [];
        });
        if (attributes.length !== 2) throw new Error('Expected one dictionary per language');
        return html.replace('<script src="/theme-boot.js">', `<meta name="werft-locales" ${attributes.sort().join(' ')} />\n    $&`);
      },
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const match = /^\/@werft\/locale-(de|en)\.json$/.exec(request.url ?? '');
        if (!match) return next();
        response.setHeader('Content-Type', 'application/json; charset=utf-8');
        response.setHeader('Cache-Control', 'no-store');
        response.end(dictionary(match[1] as 'de' | 'en'));
      });
    },
    handleHotUpdate(context) {
      const file = context.file.replaceAll('\\', '/');
      if (file.startsWith(root.replaceAll('\\', '/')) && /\/(de|en)(Lazy)?\.ts$/.test(file)) context.server.ws.send({ type: 'full-reload' });
    },
  };
}
