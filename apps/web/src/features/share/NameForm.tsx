import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { t } from '../../i18n/index.js';
import { Button, Field, Input } from '../../ui/ui.js';

/**
 * Name for the co-writing via a link. Own file so that the share page does not load the editor (Tiptap, Yjs)
 * until it is actually co-written (Audit F13).
 */
const NAME_KEY = 'werft.share.name';
const readName = () => {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
};

/** Ask for a name (once a browser has been remembered) */
export function NameForm({ onName }: { onName: (name: string) => void }) {
  const [name, setName] = useState(readName());
  function submit(e: FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    try {
      localStorage.setItem(NAME_KEY, n);
    } catch {
      /* Then every time */
    }
    onName(n);
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      <Field label={t('share.yourName')} hint={t('share.yourNameHint')}>
        <Input autoFocus value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Button type="submit" variant="primary" disabled={!name.trim()}>
        {t('share.startEditing')}
      </Button>
    </form>
  );
}
