import { Fragment, useMemo, type ReactNode } from 'react';
import { marked, type Token, type Tokens } from 'marked';

// Treat model output as untrusted text. Never mount HTML, remote media or interactive controls.
function render(tokens: Token[] = []): ReactNode {
  return tokens.map((token, i) => <Fragment key={i}>{block(token)}</Fragment>);
}

function block(token: Token): ReactNode {
  switch (token.type) {
    case 'space': case 'def': return null;
    case 'hr': return <hr />;
    case 'br': return <br />;
    case 'paragraph': return <p>{render(token.tokens)}</p>;
    case 'heading': return <h4 className="font-semibold">{render(token.tokens)}</h4>;
    case 'strong': return <strong>{render(token.tokens)}</strong>;
    case 'em': return <em>{render(token.tokens)}</em>;
    case 'del': return <del>{render(token.tokens)}</del>;
    case 'code': return <pre className="overflow-auto"><code>{token.text}</code></pre>;
    case 'codespan': return <code>{token.text}</code>;
    case 'blockquote': return <blockquote className="border-l-2 pl-3">{render(token.tokens)}</blockquote>;
    case 'list': {
      const items = token.items.map((item: Tokens.ListItem, i: number) => (
        <li key={i}>{item.task && (item.checked ? '☑ ' : '☐ ')}{render(item.tokens)}</li>
      ));
      return token.ordered ? <ol start={Number(token.start)} className="list-decimal pl-6">{items}</ol>
        : <ul className="list-disc space-y-1 pl-6">{items}</ul>;
    }
    case 'table': {
      const cells = (row: Tokens.TableCell[], Cell: 'th' | 'td') =>
        row.map((cell, i) => <Cell key={i} className="border p-2 text-left">{render(cell.tokens)}</Cell>);
      return <table><thead><tr>{cells(token.header, 'th')}</tr></thead>
        <tbody>{token.rows.map((row: Tokens.TableCell[], i: number) => <tr key={i}>{cells(row, 'td')}</tr>)}</tbody></table>;
    }
    case 'link': return <>{render(token.tokens)}{token.text !== token.href && ' (' + token.href + ')'}</>;
    case 'image': return token.text || token.raw;
    case 'text': return token.tokens ? render(token.tokens) : token.text;
    case 'escape': return token.text;
    default: return token.raw;
  }
}

export function AgentMarkdown({ body }: { body: string }) {
  const content = useMemo(() => {
    try {
      return render(marked.lexer(body, { gfm: true, breaks: true }));
    } catch {
      return <p className="whitespace-pre-wrap">{body}</p>;
    }
  }, [body]);
  return <div data-agent-draft="" className="max-h-96 min-w-0 space-y-3 overflow-auto rounded-lg bg-white p-3 leading-relaxed [overflow-wrap:anywhere] dark:bg-zinc-900">{content}</div>;
}
