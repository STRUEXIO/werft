import { newOpId } from '../../platform/api.js';
import { useState } from 'react';
import { t } from '../../i18n/index.js';
import { Button } from '../../ui/ui.js';
import { runnerCompose } from './runnerCompose.js';

const commandStyle = 'block select-all break-all rounded bg-zinc-100 p-2 text-xs dark:bg-zinc-800';

export function RunnerInstall({ locked }: { locked: boolean }) {
  const [platform, choose] = useState<'node' | 'mock' | 'codex' | 'mcp'>('node');
  const [chat, setChat] = useState(false);
  const [id] = useState(() => newOpId().replaceAll('-', '').slice(0, 12));
  const setup = platform === 'node' || platform === 'mcp' ? null : runnerCompose(window.location.origin, platform, id, chat);
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap gap-2">
        {(['node', 'mock', 'codex', 'mcp'] as const).map((kind) => (
          <Button
            type="button"
            key={kind}
            aria-pressed={platform === kind}
            disabled={locked && platform !== kind}
            variant={kind === platform ? 'primary' : 'secondary'}
            onClick={() => choose(kind)}
          >
            {kind === 'mcp' ? 'MCP' : kind === 'node' ? 'Node.js' : kind === 'mock' ? 'Docker · Mock' : 'Docker · Codex'}
          </Button>
        ))}
      </div>
      {(platform === 'node' || platform === 'codex') && (
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={chat} disabled={locked} onChange={e => setChat(e.target.checked)} />
          <span>{t('agents.runnerChat')}</span>
        </label>
      )}
      {platform === 'mcp' ? (
        <>
          <p>{t('agents.mcpPair')}</p>
          <code className={commandStyle}>
            node tools/werft-mcp-runner.mjs {window.location.origin} pair {id}
          </code>
          <p>{t('agents.mcpServe')}</p>
          <pre className={commandStyle + ' whitespace-pre-wrap'}>
            {JSON.stringify(
              {
                mcpServers: {
                  ['werft-' + id]: { command: 'node', args: ['/workspace/werft/tools/werft-mcp-runner.mjs', window.location.origin, 'serve', id] },
                },
              },
              null,
              2
            )}
          </pre>
          <p>{t('agents.mcpScope')}</p>
        </>
      ) : platform === 'node' ? (
        <>
          <p>{t('agents.runCommand')}</p>
          {['mock', 'codex'].map((type) => (
            <code key={type} className={commandStyle}>
              {type === 'codex' && chat ? 'WERFT_AGENT_CHAT=1 ' : ''}node tools/werft-{type}-runner.mjs {window.location.origin} "$HOME/.werft-{type}-{id}"
            </code>
          ))}
        </>
      ) : setup ? (
        <>
          <p>{t('agents.dockerBuild')}</p>
          <a
            className="break-all font-medium text-violet-700 underline dark:text-violet-300"
            download={setup.file}
            href={'data:text/yaml;charset=utf-8,' + encodeURIComponent(setup.content)}
          >
            {t('agents.downloadCompose')} · {setup.file}
          </a>
          <code className={commandStyle}>{setup.command} build runner</code>
          {platform === 'codex' && (
            <>
              <p>{t('agents.dockerLogin')}</p>
              <code className={commandStyle}>{setup.command} run --rm runner login</code>
            </>
          )}
          <p>{t('agents.dockerPair')}</p>
          <code className={commandStyle}>{setup.command} run --rm runner pair</code>
          <p>{t('agents.dockerServe')}</p>
          <code className={commandStyle}>{setup.command} up -d runner</code>
        </>
      ) : (
        <p role="alert">{t('agents.dockerHttps')}</p>
      )}
    </div>
  );
}
