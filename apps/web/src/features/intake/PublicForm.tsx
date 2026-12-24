import { GuestFrame } from '../../ui/GuestFrame.js';
import { FileDrop } from '../../ui/FileDrop.js';
import '../../i18n/deLazy.js';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { FORM_UPLOAD_MAX_BYTES, FORM_UPLOAD_PER_FIELD, FORM_UPLOAD_TYPES, type FormAnswer, type FormChallengeDto, type FormField, type FormReceiptDto, type FormUploadDto, type PublicFormDto } from '@werft/contracts';
import { ReceiptPanel } from './PublicStatus.js';
import { solveChallenge } from './formChallenge.js';
import { empty, pagesOf, prefilled } from './formPages.js';
import { shownFieldKeys } from '@werft/domain';
import { t, decimalText } from '../../i18n/index.js';
import { api, ApiError, newUuid } from '../../platform/api.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';

/**
 * Öffentliches Formular (G03, ADR 0064) – ohne Anmeldung. Zeigt nur das Formular selbst, nichts vom Projekt. Die
 * Einreichungs-ID entsteht beim Öffnen: doppeltes Absenden (Doppelklick, Netzabbruch) ergibt dieselbe Quittung.
 */
export default function PublicForm({ token }: { token: string }) {
  const [form, setForm] = useState<PublicFormDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, FormAnswer>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [website, setWebsite] = useState('');
  const [submissionId] = useState(newUuid);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<FormReceiptDto | null>(null);
  const [page, setPage] = useState(0);
  // ADR 0304: inside an iframe on an allowed site (`?embed=1`) the page shows only the form
  const [embedded] = useState(() => new URLSearchParams(window.location.search).get('embed') === '1');
  // ADR 0317: the computing task is solved in the background while the person fills in the form
  const solution = useRef<Promise<string> | null>(null);
  const fetchSolution = () => (solution.current = api.get<FormChallengeDto>(`/api/f/${token}/challenge`).then((c) => solveChallenge(c)));

  useEffect(() => {
    document.title = t('pform.docTitle');
    api.get<PublicFormDto>(`/api/f/${token}`).then(
      (f) => {
        setForm(f);
        if (f.challenge) void fetchSolution().catch(() => (solution.current = null));
        setAnswers(prefilled(f.fields, window.location.search));
        document.title = f.title;
      },
      (e) => setError(e instanceof ApiError && e.status === 410 ? (e.code === 'form_full' ? e.message || t('pform.full') : t('pform.closed')) : t('pform.unknown')),
    );
  }, [token]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!last) return next();
    setBusy(true);
    setFieldErrors({});
    const body = { submissionId, answers: Object.fromEntries(Object.entries(answers).filter(([k]) => shown.has(k))), ...(website ? { website } : {}) };
    const altcha = async (fresh = false) => (form?.challenge ? { altcha: await (fresh || !solution.current ? fetchSolution() : solution.current) } : {});
    try {
      try {
        setDone(await api.post<FormReceiptDto>(`/api/f/${token}`, { ...body, ...(await altcha()) }));
      } catch (err) {
        // ADR 0317: task expired (long open page) or used – solve a fresh one once, then send again
        if (!(err instanceof ApiError && err.code === 'challenge')) throw err;
        setDone(await api.post<FormReceiptDto>(`/api/f/${token}`, { ...body, ...(await altcha(true)) }));
      }
    } catch (err) {
      if (err instanceof ApiError && err.body.fieldErrors) {
        const fe = err.body.fieldErrors;
        setFieldErrors(fe);
        // ADR 0303: jump to the first page with a marked field
        const first = pages.findIndex((p) => p.some((f) => fe[f.key]));
        if (first >= 0) setPage(first);
      }
      setError(err instanceof ApiError ? err.message : t('pform.failed'));
    } finally {
      setBusy(false);
    }
  }

  const shown = form ? shownFieldKeys(form.fields, answers) : new Set<string>();
  const pages = form ? pagesOf(form.fields) : [];
  const last = page >= pages.length - 1;
  /** ADR 0303: go on only when the visible required fields of this page are filled (the server checks everything again) */
  function next() {
    const missing: Record<string, string[]> = {};
    for (const f of pages[page] ?? []) if (shown.has(f.key) && f.kind !== 'section' && (f.required || f.kind === 'consent') && empty(answers[f.key])) missing[f.key] = [t('pform.fill')];
    setFieldErrors(missing);
    if (Object.keys(missing).length) return;
    setError(null);
    setPage((p) => p + 1);
    if (!embedded) window.scrollTo({ top: 0 });
  }
  return (
    <GuestFrame brand={form?.brand ?? done?.brand} title={form?.instanceName} width="max-w-xl" bare={embedded}><div data-public-form="">
      {done ? (
        <ReceiptPanel done={done} />
      ) : !form ? (
        error ? <Notice kind="error">{error}</Notice> : <p className="text-sm text-zinc-500">{t('common.loading')}</p>
      ) : (
        <form onSubmit={submit} className="space-y-6" noValidate>
          <header className="space-y-2">
            <h1 className="text-2xl font-semibold">{form.title}</h1>
            {form.intro && page === 0 && <p className="whitespace-pre-wrap text-zinc-700 dark:text-zinc-300">{form.intro}</p>}
            {form.waitlist ? (
              <p className="rounded-xl bg-amber-50 p-3 text-sm font-medium text-amber-900 dark:bg-amber-950/40 dark:text-amber-200" data-pform-waitlist="">{t('pform.waitlist')}</p>
            ) : (
              form.left !== undefined && <p className="text-sm font-medium" data-pform-left="">{form.left === 1 ? t('pform.leftOne') : t('pform.left', { n: form.left })}</p>
            )}
            {pages.length > 1 && (
              <div className="space-y-1" data-pform-progress="">
                <p className="text-xs text-zinc-500" aria-live="polite">{t('pform.step', { n: page + 1, of: pages.length })}</p>
                <div className="h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800" aria-hidden>
                  <div className="h-full rounded-full bg-[var(--color-accent)]" style={{ width: `${((page + 1) / pages.length) * 100}%` }} />
                </div>
              </div>
            )}
          </header>
          {/* ADR 0092: bedingte Felder bleiben eingebunden (Eingaben/Dateien gehen beim Umschalten nicht verloren), aber ausgeblendet; ADR 0303: ebenso Felder anderer Seiten */}
          {pages.map((fs, pi) => fs.map((f) => (
            <div key={f.key} hidden={pi !== page || !shown.has(f.key)}>
            {f.kind === 'section' ? (
              <SectionHead field={f} />
            ) : f.kind === 'file' ? (
              <FileInput key={f.key} token={token} submissionId={submissionId} field={f} error={fieldErrors[f.key]?.[0]} onChange={(v) => setAnswers((a) => ({ ...a, [f.key]: v }))} />
            ) : (
              <FieldInput key={f.key} field={f} value={answers[f.key]} error={fieldErrors[f.key]?.[0]} onChange={(v) => setAnswers((a) => ({ ...a, [f.key]: v }))} />
            )}
            </div>
          )))}
          {/* Honigtopf: für Menschen unsichtbar, für Bots verlockend */}
          <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
            <label>
              Website
              <input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
            </label>
          </div>
          {error && <Notice kind="error">{error}</Notice>}
          {last && <p className="text-xs text-zinc-500">{t('pform.privacy')}</p>}
          <div className="flex flex-wrap gap-2">
            {page > 0 && (
              <Button type="button" variant="secondary" onClick={() => setPage((p) => p - 1)} data-pform-back="">
                {t('pform.back')}
              </Button>
            )}
            {last ? (
              <Button type="submit" variant="primary" busy={busy}>
                {t('pform.send')}
              </Button>
            ) : (
              <Button type="button" variant="primary" onClick={next} data-pform-next="">
                {t('pform.next')}
              </Button>
            )}
          </div>
        </form>
      )}
    </div></GuestFrame>
  );
}

export function FieldInput({ field: f, value, error, onChange }: { field: FormField; value: FormAnswer | undefined; error?: string; onChange: (v: FormAnswer) => void }) {
  const id = `ff-${f.key}`;
  const describe = [f.help || (f.kind === 'number' && (f.min !== undefined || f.max !== undefined)) ? `${id}-help` : '', error ? `${id}-err` : ''].filter(Boolean).join(' ') || undefined;
  const label = (
    <span className="block text-sm font-medium">
      {f.label}
      {(f.required || f.kind === 'consent') && <span className="text-red-700 dark:text-red-400"> *</span>}
    </span>
  );
  const common = { id, required: f.required || f.kind === 'consent', 'aria-invalid': !!error || undefined, 'aria-describedby': describe };
  return (
    <div className="space-y-1" data-pform-field={f.key}>
      {f.kind === 'multi' ? (
        // ADR 0099: Mehrfachauswahl als Gruppe von Ankreuzfeldern (große Tippziele)
        <fieldset aria-describedby={describe} aria-invalid={!!error || undefined}>
          <legend className="mb-1">{label}</legend>
          <div className="space-y-0.5">
            {(f.options ?? []).map((o, i) => {
              const picked = Array.isArray(value) ? value : [];
              return (
                <label key={o} className="flex min-h-11 items-center gap-2">
                  <input type="checkbox" id={i === 0 ? id : undefined} checked={picked.includes(o)} onChange={(e) => onChange(e.target.checked ? [...picked, o] : picked.filter((x) => x !== o))} className="size-5" />
                  <span>{o}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ) : f.kind === 'check' || f.kind === 'consent' ? (
        <label className="flex min-h-11 items-start gap-2">
          <input type="checkbox" {...common} checked={value === true} onChange={(e) => onChange(e.target.checked)} className="mt-1 size-5" />
          {label}
        </label>
      ) : (
        <>
          <label htmlFor={id}>{label}</label>
          {f.kind === 'long' ? (
            <textarea {...common} rows={5} value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value)} maxLength={10_000} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base dark:border-zinc-700 dark:bg-zinc-900" />
          ) : f.kind === 'choice' ? (
            <Select {...common} value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value)} className="w-full">
              <option value="">{t('pform.choose')}</option>
              {(f.options ?? []).map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </Select>
          ) : (
            <Input
              {...common}
              type={f.kind === 'email' ? 'email' : f.kind === 'phone' ? 'tel' : f.kind === 'date' ? 'date' : 'text'}
              inputMode={f.kind === 'number' ? 'decimal' : undefined}
              autoComplete={f.role === 'email' ? 'email' : f.role === 'name' ? 'name' : f.kind === 'phone' ? 'tel' : undefined}
              value={(value as string) ?? ''}
              onChange={(e) => onChange(e.target.value)}
              maxLength={500}
              className="w-full"
            />
          )}
        </>
      )}
      {(f.help || (f.kind === 'number' && (f.min !== undefined || f.max !== undefined))) && (
        <p id={`${id}-help`} className="text-xs text-zinc-500">
          {[f.help, f.kind === 'number' ? rangeText(f) : ''].filter(Boolean).join(' ')}
        </p>
      )}
      {error && (
        <p id={`${id}-err`} className="text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}

/** ADR 0073: Dateien gleich beim Wählen hochladen (an die Einreichungs-ID gebunden); der Feldwert sind ihre IDs */
function FileInput({ token, submissionId, field: f, error, onChange }: { token: string; submissionId: string; field: FormField; error?: string; onChange: (v: string) => void }) {
  const [files, setFiles] = useState<FormUploadDto[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const id = `ff-${f.key}`;
  const update = (next: FormUploadDto[]) => (setFiles(next), onChange(next.map((x) => x.id).join(',')));
  async function pick(list: File[] | null) {
    if (!list?.length) return;
    setBusy(true);
    setProblem(null);
    let next = files;
    for (const file of Array.from(list).slice(0, FORM_UPLOAD_PER_FIELD - files.length)) {
      try {
        const r = await fetch(`/api/f/${token}/files?submission=${submissionId}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name), 'x-werft-upload': '1' }, body: file });
        const body = await r.json().catch(() => ({}));
        if (!r.ok) setProblem(t('pform.fileFailed', { name: file.name, reason: body.message ?? t('pform.failed') }));
        else next = [...next, body as FormUploadDto];
      } catch {
        setProblem(t('pform.fileFailed', { name: file.name, reason: t('pform.failed') }));
      }
    }
    update(next);
    setBusy(false);
  }
  const shown = error ?? problem;
  return (
    <div className="space-y-1" data-pform-field={f.key} data-pform-file="">
      <label htmlFor={id} className="block text-sm font-medium">
        {f.label}
        {f.required && <span className="text-red-700 dark:text-red-400"> *</span>}
      </label>
      {files.length > 0 && (
        <ul className="space-y-1">
          {files.map((x) => (
            <li key={x.id} className="flex items-center gap-2 text-sm" data-pform-uploaded="">
              <span className="min-w-0 flex-1 truncate">{x.name}</span>
              <span className="text-xs text-zinc-500">{Math.max(1, Math.round(x.size / 1024))} KB</span>
              <Button type="button" variant="ghost" onClick={() => update(files.filter((y) => y.id !== x.id))} aria-label={t('pform.fileRemove', { name: x.name })}>
                ✕
              </Button>
            </li>
          ))}
        </ul>
      )}
      {files.length < FORM_UPLOAD_PER_FIELD && (
        <FileDrop label={f.label} multiple disabled={busy} accept={FORM_UPLOAD_TYPES.map((x) => `.${x}`).join(',')}
          onFiles={files => void pick(files)} inputProps={{ id, 'aria-describedby': `${id}-hint${shown ? ` ${id}-err` : ''}`, 'aria-invalid': !!shown || undefined }} />
      )}
      <p id={`${id}-hint`} className="text-xs text-zinc-500">
        {busy ? t('pform.fileUploading') : t('pform.fileHint', { n: FORM_UPLOAD_PER_FIELD, mb: FORM_UPLOAD_MAX_BYTES / 1024 / 1024 })}
      </p>
      {shown && (
        <p id={`${id}-err`} className="text-sm text-red-700 dark:text-red-400">
          {shown}
        </p>
      )}
    </div>
  );
}

const num = (n: number) => decimalText(n);
function rangeText(f: FormField) {
  if (f.min !== undefined && f.max !== undefined) return t('pform.range', { min: num(f.min), max: num(f.max) });
  if (f.min !== undefined) return t('pform.rangeMin', { min: num(f.min) });
  if (f.max !== undefined) return t('pform.rangeMax', { max: num(f.max) });
  return '';
}

export function SectionHead({ field: f }: { field: FormField }) {
  return (
    <div className="space-y-1 border-t border-zinc-200 pt-4 dark:border-zinc-800" data-pform-section={f.key}>
      <h2 className="text-lg font-semibold">{f.label}</h2>
      {f.help && <p className="whitespace-pre-wrap text-sm text-zinc-700 dark:text-zinc-300">{f.help}</p>}
    </div>
  );
}
