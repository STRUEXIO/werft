import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { t } from '../../i18n/index.js';
import { Button, Field, Input } from '../../ui/ui.js';

/**
 * Name für das Mitschreiben über einen Link. Eigene Datei, damit die Freigabeseite den Editor (Tiptap, Yjs) erst lädt,
 * wenn wirklich mitgeschrieben wird (Audit F13).
 */
const NAME_KEY = 'werft.share.name';
const readName = () => {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
};

/** Name erfragen (einmal je Browser gemerkt) */
export function NameForm({ onName }: { onName: (name: string) => void }) {
  const [name, setName] = useState(readName());
  function submit(e: FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    try {
      localStorage.setItem(NAME_KEY, n);
    } catch {
      /* dann eben jedes Mal */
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
