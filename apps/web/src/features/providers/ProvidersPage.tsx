import '../../i18n/deLazy.js';
import { lazy, Suspense, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Contact as ContactIcon, Download, KeyRound, Mail, MoreHorizontal, Phone, Plus, Search, Star, Trash2, Upload } from 'lucide-react';
import type { ProviderAccessDto, ProviderDto, ProviderImportDto } from '@werft/contracts';
import { lobbyWorkspace, rememberWorkspace } from '../../platform/lobbyWorkspace.js';
import { openViewExport, useExportSource, useViewExportOpen } from '../../platform/viewExport.js';
import { ContactWays } from '../people/PeopleCards.js';
import { CardSwitch, hueOf, initialsOf, useViewMode } from '../../ui/ViewSwitch.js';
import { FileDrop } from '../../ui/FileDrop.js';
import { Menu, MenuItem } from '../../ui/Menu.js';
import { formatDate, t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient, useMe } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { EmptyState } from '../../ui/Tool.js';
import { Button, Field, Input, Notice, Select } from '../../ui/ui.js';

const ExportSheet = lazy(() => import('../export/ExportSheet.js'));

/**
 * ADR 0348: Dienstleisterverzeichnis der Arbeitsgruppe – Firmen mit Gewerk, Ansprechperson, Vertrag und Erfahrungen
 * aus Projekten. Mitglieder lesen und pflegen; in Projekten stehen die Namen als Vorschläge bereit und lassen sich als
 * Kontakt übernehmen.
 */
const key = (ws: string) => ['providers', ws] as const;
type Form = Pick<ProviderDto, 'name' | 'trade' | 'contactName' | 'email' | 'phone' | 'website' | 'address' | 'notes' | 'contractUntil' | 'contractNote'>;
const empty: Form = { name: '', trade: '', contactName: '', email: '', phone: '', website: '', address: '', notes: '', contractUntil: null, contractNote: '' };
const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });

export function Stars({ value, label }: { value: number | null; label?: string }) {
  if (value === null) return <span className="text-xs text-zinc-500">{t('prov.noRating')}</span>;
  return (
    <span className="inline-flex items-center gap-0.5" role="img" aria-label={label ?? t('prov.ratingOf', { n: String(value).replace('.', ',') })} data-provider-rating={value}>
      {[1, 2, 3, 4, 5].map((i) => (
        <Star key={i} className={`size-3.5 ${value >= i - 0.25 ? 'fill-amber-400 text-amber-400' : 'text-zinc-300 dark:text-zinc-600'}`} aria-hidden />
      ))}
      <span className="ml-1 text-xs tabular-nums text-zinc-600 dark:text-zinc-400">{String(value).replace('.', ',')}</span>
    </span>
  );
}

/** Logo im Browser verkleinern (längste Seite ≤ 320 px, Form bleibt, WebP mit Transparenz) – nie das Original hochladen */
async function smallLogo(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const draw = (edge: number, q: number) => {
      const k = Math.min(1, edge / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * k));
      canvas.height = Math.max(1, Math.round(image.height * k));
      canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/webp', q);
    };
    for (const [edge, q] of [[320, 0.85], [240, 0.8], [160, 0.75]] as const) {
      const d = draw(edge, q);
      if (d.length < 85_000) return d;
    }
    throw new Error('too large');
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Logo oder farbige Initialen – Logos behalten ihre Form (nicht beschnitten) */
function ProviderLogo({ p, className = '', big = false }: { p: Pick<ProviderDto, 'name' | 'logoUrl'>; className?: string; big?: boolean }) {
  const h = hueOf(p.name);
  if (p.logoUrl) return <span className={`grid place-items-center overflow-hidden bg-white ${className}`}><img src={p.logoUrl} alt="" loading="lazy" draggable={false} className={`max-h-full max-w-full object-contain ${big ? 'p-4' : 'p-1'}`} data-provider-logo="" /></span>;
  return (
    <span className={`grid place-items-center font-semibold ${big ? 'text-4xl' : 'text-xs'} ${className}`} style={{ background: `linear-gradient(135deg, hsl(${h} 70% 88%), hsl(${(h + 40) % 360} 60% 78%))`, color: `hsl(${h} 45% 30%)` }} aria-hidden data-initials="">
      {initialsOf(p.name)}
    </span>
  );
}

function ContractNote({ day }: { day: string | null }) {
  if (!day) return null;
  return <span className={`text-xs ${day < new Date().toISOString().slice(0, 10) ? 'text-red-700' : 'text-zinc-500'}`}>{t('prov.contractUntil', { day: formatDate(day) })}</span>;
}

/** Excel, CSV oder vCard ins Verzeichnis übernehmen – vorhandene Namen werden übersprungen, nie überschrieben */
async function importProviders(ws: string, file: File) {
  const r = await fetch(`/api/workspaces/${ws}/providers/import?opId=${newOpId()}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-werft-upload': '1', 'x-file-name': encodeURIComponent(file.name) }, body: file });
  const data = (await r.json()) as ProviderImportDto & { message?: string };
  if (!r.ok) throw new ApiError(r.status, { code: 'import_failed', message: data.message ?? t('error.generic') } as never);
  return data;
}

function vcardOfProvider(p: ProviderDto): string {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
  const l = ['BEGIN:VCARD', 'VERSION:4.0', 'KIND:org', `FN:${esc(p.name)}`, `ORG:${esc(p.name)}`];
  if (p.trade) l.push(`TITLE:${esc(p.trade)}`, `CATEGORIES:${esc(p.trade)}`);
  if (p.email) l.push(`EMAIL;TYPE=work:${esc(p.email)}`);
  if (p.phone) l.push(`TEL;TYPE=voice:${esc(p.phone)}`);
  if (p.website) l.push(`URL:${esc(p.website)}`);
  if (p.address) l.push(`ADR:;;${esc(p.address.replace(/\n/g, ', '))};;;;`);
  const note = [p.contactName && `${t('prov.contactName')}: ${p.contactName}`, p.notes].filter(Boolean).join('\n');
  if (note) l.push(`NOTE:${esc(note)}`);
  l.push('END:VCARD');
  return l.map((x) => x.match(/.{1,74}/gu)?.join('\r\n ') ?? x).join('\r\n');
}

export default function ProvidersPage({ selected }: { selected?: string }) {
  const me = useMe().data;
  const navigate = useNavigate();
  const workspaces = (me?.workspaces ?? []).filter((w) => w.role && w.role !== 'guest');
  // aus einem Projekt kommend (?w=…) oder zuletzt gewählt – nie einfach die erste Arbeitsgruppe der Sortierung
  const [picked, setPicked] = useState<string | null>(null);
  const ws = (picked && workspaces.some((w) => w.id === picked) ? picked : lobbyWorkspace(workspaces, me?.user.id, selected)?.id) ?? '';
  const pick = (id: string) => {
    setPicked(id);
    if (me?.user.id) rememberWorkspace(me.user.id, id);
    void navigate({ to: '/dienstleister', search: { w: id }, replace: true });
  };
  const wsName = workspaces.find((w) => w.id === ws)?.name ?? '';
  const q = useQuery({ queryKey: key(ws), queryFn: () => api.get<{ items: ProviderDto[] }>(`/api/workspaces/${ws}/providers`), enabled: !!ws });
  const [find, setFind] = useState('');
  const [trade, setTrade] = useState('');
  const [archived, setArchived] = useState(false);
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const [view, setView] = useViewMode('providers', 'karten');
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const exportOpen = useViewExportOpen();
  const items = q.data?.items ?? [];
  const trades = useMemo(() => [...new Set(items.map((x) => x.trade).filter(Boolean))].sort(), [items]);
  const needle = find.trim().toLowerCase();
  const shown = items.filter((x) => x.archived === archived && (!trade || x.trade === trade) && (!needle || [x.name, x.trade, x.contactName, x.notes].join(' ').toLowerCase().includes(needle)));
  // „Ansicht exportieren“: genau die angezeigten Einträge; die Überschriften liest der Import wieder ein
  useExportSource(
    shown.length
      ? () => ({
          title: t('prov.title'),
          scope: [wsName, trade || null, needle ? t('export.scopeSearch', { q: find.trim() }) : null, archived ? t('prov.archived') : null].filter((x): x is string => !!x),
          columns: [
            { label: t('prov.name'), width: 28 },
            { label: t('prov.trade'), width: 16 },
            { label: t('prov.contactName'), width: 22 },
            { label: t('prov.email'), width: 28 },
            { label: t('prov.phone'), width: 18 },
            { label: t('prov.website'), width: 24 },
            { label: t('prov.address'), width: 30 },
            { label: t('prov.rating'), width: 8, align: 'right' as const },
            { label: t('prov.contractUntilLabel'), width: 12, nowrap: true },
            { label: t('prov.contractNote'), width: 24 },
            { label: t('prov.notes'), width: 30 },
          ],
          groups: [{ rows: shown.map((x) => [x.name, x.trade, x.contactName, x.email, x.phone, x.website, x.address, x.rating === null ? '' : String(x.rating).replace('.', ','), x.contractUntil ? formatDate(x.contractUntil) : '', x.contractNote, x.notes]) }],
          file: [t('prov.title'), wsName].filter(Boolean).join(' '),
        })
      : null,
  );
  async function runImport(file: File) {
    setImporting(true);
    try {
      const r = await importProviders(ws, file);
      queryClient.setQueryData<{ items: ProviderDto[] }>(key(ws), (x) => ({ items: [...(x?.items ?? []), ...r.items].sort((a, b) => a.name.localeCompare(b.name)) }));
      toast(t('prov.imported', { n: r.imported }), { kind: 'success' });
      if (r.skipped.length) toast(t('prov.importSkipped', { n: r.skipped.length, names: r.skipped.slice(0, 5).join(', ') + (r.skipped.length > 5 ? ' …' : '') }));
      for (const w of r.warnings.slice(0, 5)) toast(w, { kind: 'error' });
    } catch (e) {
      fail(e);
    } finally {
      setImporting(false);
    }
  }
  function downloadVcf() {
    const blob = new Blob([shown.map(vcardOfProvider).join('\r\n') + '\r\n'], { type: 'text/vcard;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${[t('prov.title'), wsName].join(' ').replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'dienstleister'}.vcf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  if (!workspaces.length) return <EmptyState>{t('times.noWorkspace')}</EmptyState>;
  const current = open && open !== 'new' ? items.find((x) => x.id === open) : undefined;
  return (
    <div className="space-y-4" data-providers-page="" data-providers-ws={ws}>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="min-w-0 flex-1 text-2xl font-semibold">{t('prov.title')}</h1>
        <Button variant="primary" onClick={() => setOpen('new')} data-provider-new="">
          <Plus className="size-4" aria-hidden /> {t('prov.new')}
        </Button>
      </div>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('prov.intro')}</p>
      <div className="flex flex-wrap items-center gap-2">
        {workspaces.length > 1 && (
          <Select value={ws} onChange={(e) => pick(e.target.value)} aria-label={t('times.workspace')} className="w-56" data-providers-workspace="">
            {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>
        )}
        <span className="relative">
          <Search className="pointer-events-none absolute top-3.5 left-3 size-4 text-zinc-400" aria-hidden />
          <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder={t('prov.find')} aria-label={t('prov.find')} className="w-56 pl-8" data-provider-find="" />
        </span>
        {trades.length > 1 && (
          <Select value={trade} onChange={(e) => setTrade(e.target.value)} aria-label={t('prov.trade')} className="w-48" data-provider-trade-filter="">
            <option value="">{t('prov.allTrades')}</option>
            {trades.map((x) => <option key={x} value={x}>{x}</option>)}
          </Select>
        )}
        {items.some((x) => x.archived) && (
          <label className="inline-flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="size-4" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
            {t('prov.archived')}
          </label>
        )}
        <span className="ml-auto flex flex-wrap items-center gap-1">
          {items.length > 0 && <CardSwitch mode={view} onChange={setView} />}
          <Menu label={t('rs.more')} text trigger={<span className="inline-flex items-center gap-2 text-sm font-medium" data-providers-more=""><MoreHorizontal className="size-4" aria-hidden /> {t('rs.more')}</span>}>
            <MenuItem onSelect={() => fileRef.current?.click()} data-providers-import="">
              <Upload className="size-4" aria-hidden /> {t('prov.import')}
            </MenuItem>
            {shown.length > 0 && (
              <MenuItem onSelect={() => openViewExport()} data-providers-export="">
                <Download className="size-4" aria-hidden /> {t('export.view')}
              </MenuItem>
            )}
            {shown.length > 0 && (
              <MenuItem onSelect={downloadVcf} data-providers-vcard="">
                <ContactIcon className="size-4" aria-hidden /> {t('people.vcard')}
              </MenuItem>
            )}
          </Menu>
          <input ref={fileRef} type="file" className="sr-only" tabIndex={-1} aria-hidden accept=".xlsx,.csv,.vcf,text/csv,text/vcard,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void runImport(f); }} data-providers-import-file="" />
        </span>
      </div>
      {importing && <p className="text-sm text-zinc-500" role="status">{t('prov.importing')}</p>}
      {!q.data ? (
        <p className="text-sm text-zinc-500">{t('common.loading')}</p>
      ) : shown.length ? (
        view === 'karten' ? (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" data-providers-cards="">
            {shown.map((x) => (
              <li key={x.id} className="group relative flex flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-md motion-reduce:transform-none dark:border-zinc-800 dark:bg-zinc-950">
                <button type="button" onClick={() => setOpen(x.id)} className="flex flex-1 flex-col text-left" data-provider={x.name}>
                  <ProviderLogo p={x} big className="aspect-[4/3] w-full border-b border-zinc-100 dark:border-zinc-800" />
                  <span className="block space-y-1 px-3 pt-3">
                    <span className="block truncate font-semibold group-hover:underline">{x.name}</span>
                    <span className="block truncate text-xs text-zinc-500">{[x.trade, x.contactName].filter(Boolean).join(' · ') || ' '}</span>
                    <Stars value={x.rating} />
                    <ContractNote day={x.contractUntil} />
                  </span>
                </button>
                <span className="flex min-h-11 items-center px-2 pb-2">
                  <ContactWays contact={x} max={4} />
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <ul className="divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800" data-providers-rows="">
            {shown.map((x) => (
              <li key={x.id} className="flex items-center gap-3 px-3 py-2 hover:bg-zinc-50 dark:hover:bg-zinc-900">
                <button type="button" onClick={() => setOpen(x.id)} className="flex min-w-0 flex-1 items-center gap-3 text-left" data-provider={x.name}>
                  <ProviderLogo p={x} className="h-11 w-16 shrink-0 rounded-lg border border-zinc-100 dark:border-zinc-800" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{x.name}</span>
                    <span className="block truncate text-xs text-zinc-500">{[x.trade, x.contactName].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="hidden shrink-0 flex-col items-end gap-0.5 sm:flex">
                    <Stars value={x.rating} />
                    <ContractNote day={x.contractUntil} />
                  </span>
                </button>
                <ContactWays contact={x} max={3} className="shrink-0" />
              </li>
            ))}
          </ul>
        )
      ) : (
        <EmptyState>{t(items.length ? 'prov.noneFound' : 'prov.none')}</EmptyState>
      )}
      {open && <ProviderSheet ws={ws} item={current} trades={trades} onClose={() => setOpen(null)} onCreated={(id) => setOpen(id)} />}
      {exportOpen && <Suspense fallback={null}><ExportSheet project={wsName} onClose={() => openViewExport(false)} /></Suspense>}
    </div>
  );
}

function ProviderSheet({ ws, item, trades, onClose, onCreated }: { ws: string; item?: ProviderDto; trades: string[]; onClose: () => void; onCreated: (id: string) => void }) {
  const [logo, setLogo] = useState<string | null | undefined>(undefined);
  const [logoError, setLogoError] = useState(false);
  const preview = logo === undefined ? (item?.logoUrl ?? null) : logo;
  const [f, setF] = useState<Form>(() => (item ? { name: item.name, trade: item.trade, contactName: item.contactName, email: item.email, phone: item.phone, website: item.website, address: item.address, notes: item.notes, contractUntil: item.contractUntil, contractNote: item.contractNote } : empty));
  const [busy, setBusy] = useState(false);
  const [stars, setStars] = useState(0);
  const [text, setText] = useState('');
  const set = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }));
  const reload = (d?: ProviderDto) => {
    if (d) queryClient.setQueryData<{ items: ProviderDto[] }>(key(ws), (x) => ({ items: (x?.items ?? []).some((y) => y.id === d.id) ? x!.items.map((y) => (y.id === d.id ? d : y)) : [...(x?.items ?? []), d].sort((a, b) => a.name.localeCompare(b.name)) }));
    else void queryClient.invalidateQueries({ queryKey: key(ws) });
  };
  async function save() {
    setBusy(true);
    try {
      if (item) {
        reload(await api.patch<ProviderDto>(`/api/workspaces/${ws}/providers/${item.id}`, { opId: newOpId(), expectedVersion: item.version, patch: { ...f, ...(logo !== undefined ? { logo } : {}) } }));
        setLogo(undefined);
        toast(t('prov.saved'));
      } else {
        const d = await api.post<ProviderDto>(`/api/workspaces/${ws}/providers`, { opId: newOpId(), ...f, ...(logo ? { logo } : {}) });
        setLogo(undefined);
        reload(d);
        onCreated(d.id);
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  const act = async (fn: () => Promise<ProviderDto | void>) => {
    try {
      const d = await fn();
      reload(d || undefined);
    } catch (e) {
      fail(e);
    }
  };
  return (
    <Sheet open onClose={onClose} title={item ? item.name : t('prov.new')}>
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), void save())} data-provider-form="">
        <div className="flex items-start gap-4">
          <div className="shrink-0 space-y-1 text-center" data-provider-logo-field="">
            <ProviderLogo p={{ name: f.name || '?', logoUrl: preview }} big className="size-24 rounded-xl border border-zinc-200 dark:border-zinc-800" />
            {preview && (
              <button type="button" className="min-h-9 text-xs text-zinc-500 hover:underline" onClick={() => setLogo(null)} data-provider-logo-remove="">
                {t('prov.logoRemove')}
              </button>
            )}
          </div>
          <div className="min-w-0 flex-1 space-y-3">
            <Field label={t('prov.name')}>
              <Input value={f.name} maxLength={200} required onChange={(e) => set({ name: e.target.value })} data-provider-name="" />
            </Field>
            <FileDrop
              compact
              label={t('prov.logo')}
              hint={t('prov.logoHint')}
              accept="image/png,image/jpeg,image/webp"
              onFiles={(files) => {
                const file = files[0];
                if (!file) return;
                setLogoError(false);
                if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 10_000_000) return setLogoError(true);
                smallLogo(file).then(setLogo, () => setLogoError(true));
              }}
            />
            {logoError && <Notice kind="error">{t('profile.imageError')}</Notice>}
          </div>
        </div>
        <datalist id="prov-trades">{trades.map((x) => <option key={x} value={x} />)}</datalist>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('prov.trade')}>
            <Input value={f.trade} maxLength={80} list="prov-trades" placeholder={t('prov.tradeHint')} onChange={(e) => set({ trade: e.target.value })} data-provider-trade="" />
          </Field>
          <Field label={t('prov.contactName')}>
            <Input value={f.contactName} maxLength={200} onChange={(e) => set({ contactName: e.target.value })} />
          </Field>
          <Field label={t('prov.email')}>
            <Input type="email" value={f.email} maxLength={254} onChange={(e) => set({ email: e.target.value })} />
          </Field>
          <Field label={t('prov.phone')}>
            <Input value={f.phone} maxLength={60} onChange={(e) => set({ phone: e.target.value })} />
          </Field>
          <Field label={t('prov.website')}>
            <Input value={f.website} maxLength={300} onChange={(e) => set({ website: e.target.value })} />
          </Field>
          <Field label={t('prov.address')}>
            <Input value={f.address} maxLength={500} onChange={(e) => set({ address: e.target.value })} />
          </Field>
          <Field label={t('prov.contractUntilLabel')}>
            <Input type="date" value={f.contractUntil ?? ''} onChange={(e) => set({ contractUntil: e.target.value || null })} />
          </Field>
          <Field label={t('prov.contractNote')}>
            <Input value={f.contractNote} maxLength={1000} placeholder={t('prov.contractHint')} onChange={(e) => set({ contractNote: e.target.value })} />
          </Field>
        </div>
        <Field label={t('prov.notes')}>
          <textarea value={f.notes} maxLength={5000} rows={3} onChange={(e) => set({ notes: e.target.value })} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 dark:border-zinc-700 dark:bg-zinc-900" />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" busy={busy} disabled={!f.name.trim()} data-provider-save="">{t('common.save')}</Button>
          {item?.email && <a className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" href={`mailto:${item.email}`}><Mail className="size-4" aria-hidden />{t('prov.write')}</a>}
          {item?.phone && <a className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" href={`tel:${item.phone.replace(/[^\d+]/g, '')}`}><Phone className="size-4" aria-hidden />{t('prov.call')}</a>}
        </div>
      </form>
      {item && <ProviderAccess ws={ws} id={item.id} />}
      {item && (
        <section className="mt-6 space-y-3 border-t border-zinc-100 pt-4 dark:border-zinc-800" data-provider-experiences="">
          <h3 className="flex items-center gap-2 font-semibold">{t('prov.experiences')} <Stars value={item.rating} /></h3>
          <div className="space-y-2 rounded-xl bg-zinc-50 p-3 dark:bg-zinc-900">
            <div className="flex items-center gap-1" role="radiogroup" aria-label={t('prov.stars')}>
              {[1, 2, 3, 4, 5].map((i) => (
                <button key={i} type="button" role="radio" aria-checked={stars === i} aria-label={t('prov.starsN', { n: i })} onClick={() => setStars(i)} className="grid size-11 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" data-provider-star={i}>
                  <Star className={`size-5 ${stars >= i ? 'fill-amber-400 text-amber-400' : 'text-zinc-400'}`} aria-hidden />
                </button>
              ))}
            </div>
            <Input value={text} maxLength={1000} placeholder={t('prov.experienceHint')} onChange={(e) => setText(e.target.value)} data-provider-exp-text="" />
            <Button disabled={!stars} onClick={() => void act(async () => { const d = await api.post<ProviderDto>(`/api/workspaces/${ws}/providers/${item.id}/experiences`, { opId: newOpId(), rating: stars, text }); setStars(0); setText(''); return d; })} data-provider-exp-add="">
              {t('prov.experienceAdd')}
            </Button>
          </div>
          <ul className="space-y-2">
            {item.experiences.map((x) => (
              <li key={x.id} className="text-sm">
                <Stars value={x.rating} />
                <span className="ml-2 text-xs text-zinc-500">{[formatDate(x.at.slice(0, 10)), x.authorName, x.projectName].filter(Boolean).join(' · ')}</span>
                {x.text && <p className="break-words">{x.text}</p>}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2 border-t border-zinc-100 pt-3 dark:border-zinc-800">
            <Button variant="ghost" onClick={() => void act(() => api.patch<ProviderDto>(`/api/workspaces/${ws}/providers/${item.id}`, { opId: newOpId(), expectedVersion: item.version, patch: { archived: !item.archived } }))}>
              {t(item.archived ? 'prov.unarchive' : 'prov.archive')}
            </Button>
            <Button variant="ghost" className="text-red-700" onClick={() => void (window.confirm(t('prov.removeConfirm', { name: item.name })) && act(async () => { await api.post(`/api/workspaces/${ws}/providers/${item.id}/remove`, { opId: newOpId() }); onClose(); }))}>
              <Trash2 className="size-4" aria-hidden /> {t('prov.remove')}
            </Button>
          </div>
        </section>
      )}
    </Sheet>
  );
}

/** Wer von diesem Dienstleister in Projekten Gastzugang hat (nur Projekte, die du leitest) – erscheint nur, wenn es welche gibt */
function ProviderAccess({ ws, id }: { ws: string; id: string }) {
  const q = useQuery({ queryKey: ['providers', ws, id, 'access'], queryFn: () => api.get<{ items: ProviderAccessDto[] }>(`/api/workspaces/${ws}/providers/${id}/access`), retry: false });
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  return (
    <section className="mt-6 space-y-2 border-t border-zinc-100 pt-4 dark:border-zinc-800" data-provider-access="">
      <h3 className="flex items-center gap-2 font-semibold">
        <KeyRound className="size-4" aria-hidden /> {t('prov.accessTitle')}
      </h3>
      <ul className="space-y-1 text-sm">
        {items.map((x) => (
          <li key={`${x.projectId}-${x.contactName}`} data-provider-access-item={x.projectName}>
            <span className="font-medium">{x.projectName}</span>
            <span className="text-zinc-600 dark:text-zinc-400">
              {' · '}
              {[x.contactName, t(x.state === 'guest' ? 'prov.accessGuest' : 'prov.accessInvited', { level: t(`guests.access.${x.access}`) }), x.until ? t('access.until', { day: formatDate(x.until) }) : t('access.open')].join(' · ')}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** ADR 0355: experience with a provider – also straight from a project contact (with the project) */
export function ExperienceForm({ ws, providerId, projectId, onDone }: { ws: string; providerId: string; projectId?: string; onDone?: (d: ProviderDto) => void }) {
  const [stars, setStars] = useState(0);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const d = await api.post<ProviderDto>(`/api/workspaces/${ws}/providers/${providerId}/experiences`, { opId: newOpId(), rating: stars, text, ...(projectId ? { projectId } : {}) });
      setStars(0);
      setText('');
      toast(t('prov.experienceSaved'));
      onDone?.(d);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 rounded-xl bg-zinc-50 p-3 dark:bg-zinc-900" data-experience-form="">
      <div className="flex items-center gap-1" role="radiogroup" aria-label={t('prov.stars')}>
        {[1, 2, 3, 4, 5].map((i) => (
          <button key={i} type="button" role="radio" aria-checked={stars === i} aria-label={t('prov.starsN', { n: i })} onClick={() => setStars(i)} className="grid size-11 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" data-experience-star={i}>
            <Star className={`size-5 ${stars >= i ? 'fill-amber-400 text-amber-400' : 'text-zinc-400'}`} aria-hidden />
          </button>
        ))}
      </div>
      <Input value={text} maxLength={1000} placeholder={t('prov.experienceHint')} onChange={(e) => setText(e.target.value)} data-experience-text="" />
      <Button disabled={!stars || busy} onClick={() => void save()} data-experience-add="">
        {t('prov.experienceAdd')}
      </Button>
    </div>
  );
}
