import '../../i18n/deLazy.js';
import { useEffect, useState, type FormEvent } from 'react';
import { Check, HelpCircle, X } from 'lucide-react';
import type { PollAnswer, PublicPollDto, PublicPollMineDto, PublicPollVoteResultDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError } from '../../platform/api.js';
import { GuestFrame } from '../../ui/GuestFrame.js';
import { Button, Input } from '../../ui/ui.js';
import { optionText } from './pollText.js';

/**
 * ADR 0308: abstimmen ohne Konto. Name frei, keine Namen anderer sichtbar. Id und Geheimnis der eigenen Antwort
 * bleiben nur in diesem Browser (localStorage) – damit lässt sie sich später ändern oder zurückziehen.
 */
const storeKey = (token: string) => `werft:poll:${token}`;
type Saved = { voteId: string; secret: string };
export function loadSaved(token: string): Saved | null {
  try {
    const raw = window.localStorage.getItem(storeKey(token));
    const v = raw ? (JSON.parse(raw) as Partial<Saved>) : null;
    return v && typeof v.voteId === 'string' && typeof v.secret === 'string' ? { voteId: v.voteId, secret: v.secret } : null;
  } catch {
    return null;
  }
}
function save(token: string, v: Saved | null) {
  try {
    if (v) window.localStorage.setItem(storeKey(token), JSON.stringify(v));
    else window.localStorage.removeItem(storeKey(token));
  } catch {
    /* privater Modus: Antwort gilt trotzdem, nur Ändern geht dann nicht */
  }
}

const ICON = { yes: Check, maybe: HelpCircle, no: X } as const;
const TONE: Record<PollAnswer, string> = { yes: 'bg-emerald-600 text-white border-emerald-600', maybe: 'bg-amber-400 text-zinc-900 border-amber-400', no: 'bg-zinc-600 text-white border-zinc-600' };

export default function PublicPoll({ token }: { token: string }) {
  const [poll, setPoll] = useState<PublicPollDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mine, setMine] = useState<PublicPollMineDto | null>(null);
  const [name, setName] = useState('');
  const [answers, setAnswers] = useState<Record<string, PollAnswer>>({});
  const [comment, setComment] = useState('');
  const [website, setWebsite] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    api.get<PublicPollDto>(`/api/a/${token}`).then(
      (p) => {
        setPoll(p);
        document.title = p.title;
      },
      (e) => setError(e instanceof ApiError && e.status === 404 ? t('ppoll.missing') : t('ppoll.error')),
    );
    const saved = loadSaved(token);
    if (saved)
      api.post<PublicPollMineDto>(`/api/a/${token}/me`, saved).then(
        (m) => {
          setMine(m);
          setName(m.name);
          setAnswers(m.answers);
          setComment(m.comment ?? '');
        },
        () => save(token, null),
      );
  }, [token]);

  function pick(id: string, a: PollAnswer) {
    setDone(null);
    setAnswers((cur) => {
      if (poll?.kind === 'choice') {
        if (!poll.multiple) return cur[id] === 'yes' ? {} : { [id]: 'yes' };
        const n = { ...cur };
        if (n[id] === 'yes') delete n[id];
        else n[id] = 'yes';
        return n;
      }
      const n = { ...cur };
      if (n[id] === a) delete n[id];
      else n[id] = a;
      return n;
    });
  }

  async function submit(e: FormEvent, withdraw = false) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const saved = loadSaved(token);
      const r = await api.put<PublicPollVoteResultDto>(`/api/a/${token}/vote`, { name: name.trim() || mine?.name || '-', answers: withdraw ? {} : answers, comment: withdraw ? null : comment.trim() || null, website, ...(saved ? saved : {}) });
      setPoll(r.poll);
      setMine(r.mine);
      if (r.secret && r.mine) save(token, { voteId: r.mine.voteId, secret: r.secret });
      if (!r.mine) {
        save(token, null);
        setAnswers({});
        setComment('');
      }
      setDone(t(withdraw ? 'ppoll.withdrawn' : mine ? 'ppoll.updated' : 'ppoll.thanks'));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('ppoll.failed'));
    } finally {
      setBusy(false);
    }
  }

  const choices = poll?.kind === 'dates' ? (poll.allowMaybe ? (['yes', 'maybe', 'no'] as const) : (['yes', 'no'] as const)) : (['yes'] as const);
  return (
    <GuestFrame brand={poll?.brand} title={poll?.instanceName} width="max-w-xl">
      <div className="space-y-6" data-public-poll="">
        {!poll ? (
          error ? <p className="rounded-lg bg-red-50 p-4 text-red-800 dark:bg-red-950 dark:text-red-300">{error}</p> : <p className="text-zinc-500">{t('ppoll.loading')}</p>
        ) : (
          <form onSubmit={(e) => void submit(e)} className="space-y-6">
            <header className="space-y-2">
              <h1 className="text-2xl font-semibold">{poll.title}</h1>
              {poll.description && <p className="whitespace-pre-wrap text-zinc-700 dark:text-zinc-300">{poll.description}</p>}
              <p className="text-sm text-zinc-500">
                {[t(poll.voters === 1 ? 'polls.votersOne' : 'polls.voters', { n: poll.voters }), poll.state === 'closed' ? t('polls.state.closed') : !poll.canVote ? t('polls.state.ended') : null].filter(Boolean).join(' · ')}
              </p>
            </header>
            <ul className="space-y-2">
              {poll.options.map((o) => {
                const result = poll.resultOptionId === o.id;
                return (
                  <li key={o.id} className={`space-y-2 rounded-lg border p-3 ${result ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40' : 'border-zinc-200 dark:border-zinc-800'}`} data-public-poll-option={o.id}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 flex-1 font-medium">
                        {optionText(o)}
                        {result && <span className="ml-2 text-xs text-emerald-800 dark:text-emerald-300">{t('polls.chosen')}</span>}
                      </span>
                      {poll.canVote && (
                        <span role="group" aria-label={t('polls.answerFor', { option: optionText(o) })} className="flex gap-1">
                          {choices.map((a) => {
                            const Icon = ICON[a];
                            const on = answers[o.id] === a;
                            return (
                              <button key={a} type="button" aria-pressed={on} onClick={() => pick(o.id, a)} className={`flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border px-2 text-sm ${on ? TONE[a] : 'border-zinc-300 dark:border-zinc-700'}`} data-public-poll-answer={a}>
                                <Icon className="size-4" aria-hidden />
                                <span>{t(poll.kind === 'dates' ? (`polls.answer.${a}` as MessageKey) : 'polls.choose')}</span>
                              </button>
                            );
                          })}
                        </span>
                      )}
                    </div>
                    {o.yes !== null && (
                      <p className="text-xs text-zinc-600 dark:text-zinc-400">{poll.kind === 'dates' ? t(poll.allowMaybe ? 'polls.countsMaybe' : 'polls.counts', { yes: o.yes ?? 0, maybe: o.maybe ?? 0, no: o.no ?? 0 }) : t(o.yes === 1 ? 'polls.countChoiceOne' : 'polls.countChoice', { n: o.yes ?? 0 })}</p>
                    )}
                  </li>
                );
              })}
            </ul>
            {poll.canVote && (
              <>
                <label className="block space-y-1">
                  <span className="text-sm font-medium">
                    {t('ppoll.name')}
                    <span className="text-red-700 dark:text-red-400"> *</span>
                  </span>
                  <Input required value={name} maxLength={80} autoComplete="name" onChange={(e) => setName(e.target.value)} data-public-poll-name="" />
                </label>
                <label className="block space-y-1">
                  <span className="text-sm font-medium">{t('polls.comment')}</span>
                  <Input value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} />
                </label>
                {/* Honigtopf – für Menschen unsichtbar */}
                <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
                  <label>
                    Website
                    <input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
                  </label>
                </div>
                <p className="text-xs text-zinc-500">{t('ppoll.privacy')}</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" variant="primary" busy={busy} disabled={!Object.keys(answers).length && !comment.trim()} data-public-poll-send="">
                    {mine ? t('polls.update') : t('polls.send')}
                  </Button>
                  {mine && (
                    <Button type="button" variant="ghost" busy={busy} onClick={(e) => void submit(e as unknown as FormEvent, true)} data-public-poll-withdraw="">
                      {t('ppoll.withdraw')}
                    </Button>
                  )}
                </div>
              </>
            )}
            {done && (
              <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200" data-public-poll-done="">
                {done}
              </p>
            )}
            {error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-300">{error}</p>}
          </form>
        )}
      </div>
    </GuestFrame>
  );
}
