import '../../i18n/deLazy.js';
import { useState } from 'react';
import { Copy } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { copyText } from '../../platform/clipboard.js';
import { Button } from '../../ui/ui.js';

export function InvitationLink({ link, contact = false }: { link: string; contact?: boolean }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <div className="min-w-0 space-y-2" data-invitation-link="">
      <span className="block">{t(contact ? 'access.linkHint' : 'ws.inviteLink')}</span>
      {(!contact || copied === false) && (
        <code className="block select-all whitespace-normal break-all text-sm">{link}</code>
      )}
      <Button type="button" data-contact-access-link={contact ? '' : undefined}
        onClick={() => void copyText(link).then(setCopied)}>
        <Copy className="size-4" aria-hidden />{t('ws.copyInviteLink')}
      </Button>
      <span role="status" className="block">{copied === null ? null : t(copied ? 'ws.copied' : 'ws.copyFailed')}</span>
    </div>
  );
}
