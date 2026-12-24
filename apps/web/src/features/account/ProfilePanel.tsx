import { useEffect, useState } from 'react';
import '../../i18n/deLazy.js';
import { hintStates, resetHints, setHintState } from '../hints/hints.js';
import { toast } from '../../platform/toast.js';
import { queryClient, useMe } from '../../platform/queries.js';
import { api, newOpId } from '../../platform/api.js';
import { t } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { DetailSection } from '../../ui/DetailSection.js';
import { UserRound, SlidersHorizontal, Lightbulb, Bell, Database, CalendarClock, Send } from 'lucide-react';
import { Availability } from '../capacity/Availability.js';
import { Button, Field, Input } from '../../ui/ui.js';
import { ImagePicker, useSettingsSave } from '../admin/forms.js';
import { ApiTokens } from './ApiTokens.js';
import { CalDavAccesses } from './CalDavAccesses.js';
import { DriveConnections } from './DriveConnections.js';
import { DisplaySettings } from './DisplaySettings.js';
import { NotifySettings } from '../inbox/NotifySettings.js';
import { LoginMethods } from './LoginMethods.js';
import { PersonalData } from './PersonalData.js';
import { DeliveriesPanel } from '../admin/DeliveriesPanel.js';
export default function ProfilePanel({ onClose }: { onClose: () => void }) {
  const { data } = useMe();
  const [notifyOpen, setNotifyOpen] = useState(false);
  const user = data!.user;
  const [name, setName] = useState(user.name),
    [image, setImage] = useState(user.image);
  const form = useSettingsSave('/api/me/profile', user.updatedAt);
  return (
    <Sheet open onClose={onClose} title={t('profile.edit')} wide tinted>
      <div className="space-y-4" data-profile-sections="">
      <DetailSection id="profile-personal" title={t('profile.personal')} icon={UserRound}>
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          void form.save({ name, image });
        }}
      >
        <Field label={t('admin.name')}>
          <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} />
        </Field>
        <Field label={t('admin.email')} hint={t('profile.emailHint')}>
          <Input value={user.email} readOnly />
        </Field>
        <ImagePicker label={t('profile.image')} hint={t('profile.imageHint')} value={image} onChange={setImage} />
        {form.feedback}
        <Button type="submit" variant="primary" busy={form.busy}>
          {t('common.save')}
        </Button>
      </form>
      </DetailSection>
      {/* 0.151 (ADR 0153): persönliche Darstellung */}
      <DetailSection id="profile-display" title={t('look.title')} icon={SlidersHorizontal}>
        <DisplaySettings signedIn />
      </DetailSection>
      <DetailSection id="profile-notify" title={t('inbox.title')} icon={Bell}><p className="text-sm text-zinc-500">{t('notify.profileHint')}</p><Button onClick={() => setNotifyOpen(true)}>{t('notify.settings')}</Button></DetailSection>
      {notifyOpen && <Sheet open wide title={t('notify.settings')} onClose={() => setNotifyOpen(false)}><NotifySettings /></Sheet>}
      <HintSettings />
      {!data!.linkAccess && <LoginMethods />}
      {/* ADR 0095: nur für Mitglieder einer Arbeitsgruppe (keine Gäste, keine Linkgäste) */}
      {!data!.linkAccess && data!.workspaces.some((w) => w.role && w.role !== 'guest') && <ApiTokens />}
      {/* ADR 0370: Aufgaben-Apps über CalDAV */}
      {!data!.linkAccess && data!.workspaces.some((w) => w.role && w.role !== 'guest') && <CalDavAccesses />}
      {/* ADR 0363: own connections to external storage services */}
      {!data!.linkAccess && data!.workspaces.some((w) => w.role && w.role !== 'guest') && <DriveConnections />}
      {/* F11 (ADR 0289): Arbeitszeit und Abwesenheiten für die Auslastung */}
      {!data!.linkAccess && data!.workspaces.some((w) => w.role && w.role !== 'guest') && (
        <DetailSection id="profile-availability" title={t('avail.title')} icon={CalendarClock}>
          <Availability />
        </DetailSection>
      )}
      {/* F14 (ADR 0287): Auskunft und Löschung */}
      {!data!.linkAccess && (
        <DetailSection id="profile-data" title={t('privacy.title')} icon={Database}>
          <PersonalData base="/api/me" email={user.email} self onDeleted={() => { queryClient.clear(); window.location.assign('/anmelden'); }} />
        </DetailSection>
      )}
      {/* ADR 0300: welche Mails Werft dir geschickt hat */}
      {!data!.linkAccess && (
        <DetailSection id="profile-mails" title={t('delivery.ownTitle')} icon={Send}>
          <DeliveriesPanel base="/api/me/deliveries" own />
        </DetailSection>
      )}
      </div>
    </Sheet>
  );
}

/** AF10: Produkttipps im Profil aus- und wieder einschalten; Einführungen und abgelehnte Vorschläge zurücksetzen */
function HintSettings() {
  const [tips, setTips] = useState<boolean | null>(null);
  useEffect(() => {
    void hintStates().then((s) => setTips(s.tips));
  }, []);
  return (
    <DetailSection id="profile-hints" title={t('hints.tips')} icon={Lightbulb}>
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 size-5 accent-[var(--color-accent)]"
          checked={tips ?? true}
          disabled={tips === null}
          onChange={(e) => {
            const on = e.target.checked;
            setTips(on);
            void setHintState('_tips', on ? null : 'off').catch(() => setTips(!on));
          }}
        />
        <span>
          <span className="font-medium">{t('hints.tips')}</span>
          <span className="block text-zinc-500">{t('hints.tipsHelp')}</span>
        </span>
      </label>
      <Button
        variant="ghost"
        onClick={() =>
          void resetHints().then(
            (s) => {
              setTips(s.tips);
              toast(t('hints.resetDone'));
            },
            () => toast(t('sync.failed', { message: t('error.generic') }), { kind: 'error' }),
          )
        }
      >
        {t('hints.reset')}
      </Button>
      {/* AF14: „Weiterarbeiten“ beruht auf zuletzt geöffneten Inhalten – auf Wunsch löschen */}
      <Button
        variant="ghost"
        onClick={() =>
          void api.del('/api/me/recent', { opId: newOpId() }).then(
            () => {
              void queryClient.invalidateQueries({ queryKey: ['recent'] });
              toast(t('recent.cleared'));
            },
            () => toast(t('sync.failed', { message: t('error.generic') }), { kind: 'error' }),
          )
        }
      >
        {t('recent.clear')}
      </Button>
    </DetailSection>
  );
}
