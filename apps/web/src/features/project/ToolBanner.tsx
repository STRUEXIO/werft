import type { MessageKey } from '../../i18n/index.js';
import { t } from '../../i18n/index.js';
import { useLively } from '../../platform/display.js';
import { TOOL_ICONS } from './toolIcons.js';
import type { Tool } from './Overview.js';

/**
 * ADR 0248: tool heading in the lively style – icon tile in the project colour, name and one line of what the tool is
 * for. The calm style keeps the plain tool view (the active tab already names the tool).
 */
export function ToolBanner({ tool }: { tool: Tool }) {
  const lively = useLively();
  if (!lively) return null;
  const Icon = TOOL_ICONS[tool];
  const hint = t(`tools.${tool}.hint` as MessageKey);
  return (
    <div className="mb-4 flex min-w-0 items-center gap-3" data-tool-banner={tool}>
      <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-xl text-[var(--color-accent-text)]" style={{ background: 'color-mix(in srgb, var(--color-accent) 12%, transparent)' }}>
        <Icon className="size-5" />
      </span>
      <div className="min-w-0">
        <h1 className="text-lg font-semibold leading-tight">{t(`tools.${tool}` as MessageKey)}</h1>
        <p className="truncate text-sm text-zinc-500">{hint.split(/(?<=[.!?])\s/)[0]}</p>
      </div>
    </div>
  );
}
