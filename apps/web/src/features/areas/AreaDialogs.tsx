import { assignArea, createArea, moveArea, removeAreaMember, setAreaMember, updateArea } from './areaCommands.js';
import { useMemo, useState } from 'react';
import '../../i18n/deLazy.js';
import { SymbolPicker } from '../../ui/SymbolPicker.js';
import { ColorPicker } from '../../ui/ColorPicker.js';
import { Check, FolderTree, Layers, Lock, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Plus, UserCheck, UserLock, Users } from 'lucide-react';
import { AREA_MAX_DEPTH, type AreaDto, type AreaRole, type ProjectSnapshotDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { ConfirmDialog } from '../../ui/Dialog.js';
import { Menu, MenuItem, MenuSeparator } from '../../ui/Menu.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Select } from '../../ui/ui.js';
import { Avatar } from '../project/Pickers.js';
import {
  areaPicker,
  canManageArea,
  depthOf,
  isPrivateArea,
  setAreaBarCollapsed,
  setAreaFilter,
  subtreeOf,
  teamOnly,
  useAreaBarCollapsed,
  useAreaPicker,
  type AreaFilter,
} from './areaActions.js';
import { nameOr } from '../../platform/names.js';

import { AREA_COLORS, areaTree } from './AreaBar.js';

const dot = (color: string | null) => <span className="size-2.5 shrink-0 rounded-full" style={{ background: color ?? '#a1a1aa' }} aria-hidden />;

/** ADR 0134: gemeinsamer Farbwähler – die acht Vorschläge bleiben die schnelle Auswahl, eigene Farbe jederzeit */
function ColorChoice({ value, onChange, name }: { value: string | null; onChange: (c: string) => void; name?: string }) {
  return (
    <ColorPicker
      label={t('areas.color')}
      value={value}
      onChange={(c) => c && onChange(c)}
      palette={AREA_COLORS.map((c, i) => ({ value: c, name: t('areas.colorN', { n: i + 1 }), css: c }))}
      preview={(c) => (
        <span className="inline-flex min-h-10 items-center gap-2 rounded-lg px-2 text-sm font-medium">
          <span aria-hidden className="size-3 rounded-full" style={{ background: c ?? '#a1a1aa' }} />
          {name || t('areas.namePlaceholder')}
        </span>
      )}
      data-area-color=""
    />
  );
}

export function CreateArea({ snapshot, areas, meId, parentId, onClose }: { snapshot: ProjectSnapshotDto; areas: AreaDto[]; meId: string; parentId: string | null; onClose: () => void }) {
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<AreaDto['icon']>(null);
  const [color, setColor] = useState(AREA_COLORS[areas.length % AREA_COLORS.length]!);
  const parent = parentId ? areas.find((a) => a.id === parentId) : null;
  const submit = () => {
    if (!name.trim()) return;
    const id = createArea(snapshot.project.id, areas, meId, name.trim().slice(0, 80), parentId, color, icon);
    setAreaFilter(snapshot.project.id, id);
    onClose();
  };
  return (
    <Sheet open onClose={onClose} title={parent ? t('areas.addSubTitle', { name: parent.name }) : t('areas.add')}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {!areas.length && <p className="text-sm text-zinc-500">{t('areas.firstHint')}</p>}
        <label className="block text-sm font-medium">
          {t('areas.name')}
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className="mt-1" placeholder={t('areas.namePlaceholder')} />
        </label>
        <div className="space-y-1">
          <p className="text-sm font-medium">{t('areas.color')}</p>
          <ColorChoice value={color} onChange={setColor} name={name} />
        </div>
        <SymbolPicker value={icon} onChange={setIcon} />
        <Button type="submit" variant="primary" disabled={!name.trim()}>
          {t('areas.create')}
        </Button>
      </form>
    </Sheet>
  );
}

/** Name, Farbe und Team; ohne Leitungsrecht nur lesen */
export function AreaSettings({ snapshot, areas, area, meId, onClose }: { snapshot: ProjectSnapshotDto; areas: AreaDto[]; area: AreaDto; meId: string; onClose: () => void }) {
  const manage = canManageArea(areas, area.id, meId, snapshot.project.role === 'lead');
  const [name, setName] = useState(area.name);
  const names = new Map(snapshot.members.map((m) => [m.userId, m.name]));
  // Gäste kommen in kein Team (P15) – ihre Sicht regelt die Freigabe
  const outside = snapshot.members.filter((m) => m.role !== 'guest' && !area.members.some((x) => x.userId === m.userId));
  const [adding, setAdding] = useState('');
  return (
    <Sheet open onClose={onClose} title={area.name} tinted>
      <div className="space-y-4">
        {manage && (
          <section className="sheet-surface space-y-3">
            <label className="block text-sm font-medium">
              {t('areas.name')}
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
                className="mt-1"
                onBlur={() => name.trim() && name.trim() !== area.name && updateArea(area, { name: name.trim() })}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              />
            </label>
            <div className="space-y-1">
              <p className="text-sm font-medium">{t('areas.color')}</p>
              <ColorChoice value={area.color} onChange={(c) => updateArea(area, { color: c })} name={area.name} />
            </div>
            <SymbolPicker value={area.icon} onChange={icon => updateArea(area, {icon})} />
            {area.visibility === 'private' ? (
              <p className="flex items-start gap-2 text-sm text-zinc-600 dark:text-zinc-300" data-area-private-hint="">
                <UserLock className="mt-0.5 size-4 shrink-0" aria-hidden /> {t('areas.private.hint')}
              </p>
            ) : (
            <fieldset className="space-y-1">
              <legend className="text-sm font-medium">{t('areas.visibility')}</legend>
              {(['project', 'team'] as const).map((v) => (
                <label key={v} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg px-2 py-2 hover:bg-zinc-100 dark:hover:bg-zinc-900">
                  <input type="radio" name={`vis-${area.id}`} className="mt-1" checked={area.visibility === v} onChange={() => updateArea(area, { visibility: v })} />
                  <span>
                    <span className="block text-sm">{t(`areas.visibility.${v}`)}</span>
                    <span className="block text-xs text-zinc-500">{t(`areas.visibility.${v}.hint`)}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            )}
          </section>
        )}
        {area.visibility !== 'private' && (
        <section className="sheet-surface space-y-3">
          <h3 className="text-sm font-medium">{t('areas.team')}</h3>
          <p className="text-xs text-zinc-500">{teamOnly(areas, area.id) ? t('areas.teamHintHidden', { name: teamOnly(areas, area.id)!.name }) : t('areas.teamHint')}</p>
          <ul className="space-y-1">
            {area.members.map((m) => (
              <li key={m.userId} className="flex min-h-11 flex-wrap items-center gap-2 border-b border-zinc-100 py-2 last:border-0 dark:border-zinc-800">
                <Avatar name={names.get(m.userId) ?? '?'} image={snapshot.members.find(p => p.userId === m.userId)?.image} />
                <span className="min-w-0 flex-[1_1_8rem] break-words text-sm">{nameOr(names, m.userId)}</span>
                {manage ? (
                  <>
                    <Select value={m.role} onChange={(e) => setAreaMember(area, m.userId, e.target.value as AreaRole)} aria-label={t('areas.roleOf', { name: names.get(m.userId) ?? '' })}>
                      <option value="lead">{t('areas.role.lead')}</option>
                      <option value="member">{t('areas.role.member')}</option>
                    </Select>
                    <Button variant="ghost" onClick={() => removeAreaMember(area, m.userId)} aria-label={t('areas.removeMember', { name: names.get(m.userId) ?? '' })}>
                      ✕
                    </Button>
                  </>
                ) : (
                  <span className="text-xs text-zinc-500">{t(m.role === 'lead' ? 'areas.role.lead' : 'areas.role.member')}</span>
                )}
              </li>
            ))}
            {!area.members.length && <li className="text-sm text-zinc-500">{t('areas.noTeam')}</li>}
          </ul>
          {manage && outside.length > 0 && (
            <div className="flex gap-2">
              <Select value={adding} onChange={(e) => setAdding(e.target.value)} aria-label={t('areas.addMember')} className="min-w-0 flex-1">
                <option value="">{t('areas.addMember')}</option>
                {outside.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.name}
                  </option>
                ))}
              </Select>
              <Button
                disabled={!adding}
                onClick={() => {
                  setAreaMember(area, adding, 'member');
                  setAdding('');
                }}
              >
                {t('areas.addMemberButton')}
              </Button>
            </div>
          )}
        </section>
        )}
      </div>
    </Sheet>
  );
}

/** Verschieben ohne Ziehen: neue Ober-Ebene wählen (nie unter sich selbst, höchstens drei Ebenen) */
export function MoveArea({ areas, area, meId, isLead, onClose }: { areas: AreaDto[]; area: AreaDto; meId: string; isLead: boolean; onClose: () => void }) {
  const below = subtreeOf(areas, area.id);
  const height = (id: string): number => 1 + Math.max(0, ...areas.filter((a) => a.parentId === id).map((a) => height(a.id)));
  const h = height(area.id);
  const options = areaTree(areas).filter(({ area: a }) => a.visibility !== 'private' && !below.has(a.id) && depthOf(areas, a.id) + h <= AREA_MAX_DEPTH && canManageArea(areas, a.id, meId, isLead));
  const go = (parentId: string | null) => {
    moveArea(area, parentId, null);
    onClose();
  };
  return (
    <Sheet open onClose={onClose} title={t('areas.moveTitle', { name: area.name })}>
      <ul className="space-y-1">
        <li className="mb-3 border-b border-zinc-200 pb-3 dark:border-zinc-700">
          <button type="button" disabled={!isLead || !area.parentId} aria-describedby="area-move-top-help" onClick={() => go(null)} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-sm font-medium hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800">
            <FolderTree className="size-4 shrink-0" aria-hidden /> {t('areas.top')}
          </button>
          <p id="area-move-top-help" className="px-2 text-xs text-zinc-500">{t(!area.parentId ? 'areas.topCurrent' : isLead ? 'areas.topHelp' : 'areas.topLeadOnly')}</p>
        </li>
        {options.map(({ area: a, depth }) => (
          <li key={a.id}>
            <button
              type="button"
              disabled={a.id === area.parentId}
              onClick={() => go(a.id)}
              className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800"
              style={{ paddingLeft: 8 + depth * 14 }}
            >
              {dot(a.color)} {a.name}
            </button>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

/** „In Bereich verschieben …“ – ein Fenster für Listen, Ordner, Seiten und Themen */
export function AreaPickerSheet({ areas }: { areas: AreaDto[] }) {
  const target = useAreaPicker();
  // ADR 0210: Wechsel über die Grenze eines privaten Bereichs erst nach Rückfrage
  const [asking, setAsking] = useState<{ areaId: string | null; kind: 'publish' | 'hide' } | null>(null);
  if (!target) return null;
  const close = () => {
    setAsking(null);
    areaPicker.close();
  };
  const go = (areaId: string | null) => {
    assignArea(target.kind, target.projectId, target.id, areaId);
    close();
  };
  const choose = (areaId: string | null) => {
    const from = isPrivateArea(areas, target.areaId);
    const to = isPrivateArea(areas, areaId);
    if (from !== to) setAsking({ areaId, kind: from ? 'publish' : 'hide' });
    else go(areaId);
  };
  const askName = asking ? (asking.areaId ? (areas.find((a) => a.id === asking.areaId)?.name ?? '') : t('areas.general')) : '';
  return (
    <Sheet open onClose={close} title={t('areas.assignTitle', { name: target.name })}>
      {asking ? (
        <div className="space-y-4" data-area-private-confirm={asking.kind}>
          <p className="text-sm">{t(asking.kind === 'publish' ? 'areas.private.publishText' : 'areas.private.hideText', { name: target.name, target: askName })}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => go(asking.areaId)}>
              {t(asking.kind === 'publish' ? 'areas.private.publishConfirm' : 'areas.private.hideConfirm')}
            </Button>
            <Button variant="ghost" onClick={() => setAsking(null)}>
              {t('common.back')}
            </Button>
          </div>
        </div>
      ) : (
      <ul className="space-y-1">
        {areaTree(areas).map(({ area, depth }) => (
          <li key={area.id}>
            <button
              type="button"
              disabled={area.id === target.areaId}
              onClick={() => choose(area.id)}
              className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800"
              style={{ paddingLeft: 8 + depth * 14 }}
            >
              {dot(area.color)} {area.name}
              {area.visibility === 'private' && <UserLock className="size-3.5 text-zinc-400" aria-label={t('areas.private.mark')} />}
              {area.id === target.areaId && <Check className="ml-auto size-4" aria-hidden />}
            </button>
          </li>
        ))}
        <li>
          <button type="button" disabled={!target.areaId} onClick={() => choose(null)} className="min-h-11 w-full rounded-lg px-2 text-left text-sm hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800">
            {t('areas.general')}
          </button>
        </li>
      </ul>
      )}
    </Sheet>
  );
}

/** Kleiner Hinweis, zu welchem Bereich etwas gehört (in „Ganzes Projekt“) */
