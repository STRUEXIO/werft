import type { AiStatusDto, AiUse } from '@werft/contracts';

/** ADR 0330: the model a group of functions uses (own model or the default) – shown before sending */
export const modelOf = (status: Pick<AiStatusDto, 'model' | 'models'>, use: AiUse) => status.models?.[use] ?? status.model ?? '';
