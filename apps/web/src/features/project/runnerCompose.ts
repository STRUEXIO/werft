import template from '../../../../../docker-compose.runner.yml?raw';

export function runnerCompose(origin: string, type: 'mock' | 'codex', id: string, chat = false) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || !/^[a-z0-9.-]+(:\d+)?$/i.test(url.host) || url.origin !== origin || !/^[a-f0-9]{12}$/.test(id)) return null;
  const project = 'werft-runner-' + type + '-' + id;
  const file = project + '.yml';
  const content = template
    .replace('${WERFT_AGENT_CHAT:-0}', type === 'codex' && chat ? '1' : '0')
    .replaceAll('${WERFT_RUNNER_KIND:-mock}', type)
    .replace('${WERFT_RUNNER_URL:?Set the trusted Werft HTTPS origin}', origin)
    .replace(/^name: .+/, 'name: ' + project);
  const command = 'docker compose -f ' + file;
  return { file, content, command };
}
