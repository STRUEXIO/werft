import { useState } from 'react';
import type { TaskStatusDto } from '@werft/contracts';
import { SymbolPicker } from '../../ui/SymbolPicker.js';
import { StatusBadge } from './StatusBadge.js';
import { Check } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button } from '../../ui/ui.js';
import { COLUMN_WIDTH, columnWidth } from './boardLayout.js';
import { setStatusColor } from './boardActions.js';

const COLORS = [null, '#64748b', '#2563eb', '#0891b2', '#0d9488', '#16a34a', '#ca8a04', '#ea580c', '#dc2626', '#9333ea', '#db2777'] as const;
const COLOR_NAMES = ['board.color0', 'board.color1', 'board.color2', 'board.color3', 'board.color4', 'board.color5', 'board.color6', 'board.color7', 'board.color8', 'board.color9', 'board.color10'] as const;
const WIDTHS = [{ value: 240, label: 'board.width0' }, { value: 288, label: 'board.width1' }, { value: 400, label: 'board.width2' }] as const;

export function ColumnAppearance(p: { projectId: string; status: TaskStatusDto; width: number; canManage: boolean; onWidth: (n: number) => void; onClose: () => void }) {
  const [icon, setIcon] = useState(p.status.icon ?? null);
  const [color, setColor] = useState(p.status.color);
  const [width, setWidth] = useState(p.width);
  return <Sheet open onClose={p.onClose} title={t('board.appearanceTitle', { name: p.status.name })}>
    <form className="space-y-6" onSubmit={e => {
      e.preventDefault();
      p.onWidth(width);
      if (p.canManage && (color !== p.status.color || icon !== (p.status.icon ?? null))) setStatusColor(p.projectId, p.status, color, icon);
      p.onClose();
    }}>
      <fieldset className="space-y-3" disabled={!p.canManage}>
        <legend className="text-sm font-semibold">{t('board.color')}</legend>
        <p className="text-sm text-zinc-500">{t(p.canManage ? 'board.colorShared' : 'board.colorReadOnly')}</p>
        <div className="flex flex-wrap gap-2">
          {COLORS.map((c, i) => <button key={c ?? 'none'} type="button" aria-label={t(COLOR_NAMES[i]!)} aria-pressed={color === c} title={t(COLOR_NAMES[i]!)}
            onClick={() => setColor(c)} className="grid size-11 place-items-center rounded-xl border border-zinc-300 disabled:opacity-50 dark:border-zinc-600" style={{ backgroundColor: c ?? undefined }}>
            {color === c ? <Check className={`size-5 ${c ? 'text-white' : ''}`} aria-hidden /> : !c ? <span aria-hidden>∅</span> : null}
          </button>)}
        </div>
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input type="color" value={color ?? '#64748b'} onChange={e => setColor(e.target.value)} className="h-11 w-14 cursor-pointer rounded-lg" />
          {t('board.customColor')}
        </label>
      </fieldset>
      <fieldset disabled={!p.canManage}><SymbolPicker value={icon} onChange={setIcon} /></fieldset>
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">{t('board.width')}</legend>
        <p className="text-sm text-zinc-500">{t('board.widthPersonal')}</p>
        <label className="flex items-center gap-4">
          <span className="sr-only">{t('board.width')}</span>
          <input type="range" min={COLUMN_WIDTH.min} max={COLUMN_WIDTH.max} step={8} value={width} onChange={e => setWidth(columnWidth(Number(e.target.value)))} className="min-h-11 min-w-0 flex-1 accent-[var(--color-accent)]" />
          <output className="w-16 text-right text-sm tabular-nums">{width} px</output>
        </label>
        <div className="flex flex-wrap gap-2">
          {WIDTHS.map(({ value, label }) => <Button type="button" key={value} variant={width === value ? 'secondary' : 'ghost'} aria-pressed={width === value} onClick={() => setWidth(value)}>{t(label)}</Button>)}
        </div>
      </fieldset>
      <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-700" style={{ backgroundColor: color ? `color-mix(in srgb, ${color} 12%, transparent)` : undefined, borderTop: color ? `3px solid ${color}` : undefined }}>
        <p className="mb-3 text-sm font-semibold"><StatusBadge status={{...p.status,color,icon}} /></p>
        <div className="rounded-lg border border-zinc-200 bg-white p-3 text-sm shadow-sm dark:border-zinc-700 dark:bg-zinc-900">{t('board.previewCard')}</div>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={p.onClose}>{t('common.cancel')}</Button>
        <Button type="submit" variant="primary">{t('common.save')}</Button>
      </div>
    </form>
  </Sheet>;
}
