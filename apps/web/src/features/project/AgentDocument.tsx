import { useState } from 'react';
import { t } from '../../i18n/index.js';
import { Button, Input } from '../../ui/ui.js';

export function AgentDocument({ title, created, href, open, save }: {
  title: string;
  created: boolean;
  href?: string;
  open?: () => void;
  save: (title: string) => Promise<boolean>;
}) {
  const [draft, edit] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (created) {
    if (open) return <Button type="button" onClick={open}>{t('agents.openDoc')}</Button>;
    return href ? <a className="text-sm underline" href={href}>{t('agents.openDoc')}</a> : <small>{t('agents.docUnavailable')}</small>;
  }
  if (draft === null) return <Button type="button" onClick={() => edit(title.slice(0, 200))}>{t('agents.toDoc')}</Button>;
  return (
    <div className="grid gap-2 py-2 text-sm">
      <label>{t('agents.docTitle')}
        <Input maxLength={200} disabled={busy} value={draft} onChange={(e) => edit(e.target.value)} />
      </label>
      <p>{t('agents.docVisibility')}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy || !draft.trim()} onClick={async () => {
          setBusy(true);
          try {
            if (await save(draft.trim())) edit(null);
          } finally {
            setBusy(false);
          }
        }}>{t('agents.createDoc')}</Button>
        <Button type="button" disabled={busy} onClick={() => edit(null)}>{t('common.cancel')}</Button>
      </div>
    </div>
  );
}
