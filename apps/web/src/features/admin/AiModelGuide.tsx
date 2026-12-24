import '../../i18n/deLazy.js';
import { AI_CATALOG, AI_USE_TIER, AI_USES, modelInfo, type AiTier, type AiUse } from '@werft/contracts';
import { locale, t, type MessageKey } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';

/** ADR 0331: Hinweise zur Modellwahl – Klasse, Listenpreis, wofür das Modell passt */
const RANK: Record<AiTier, number> = { small: 0, medium: 1, strong: 2, top: 3 };
const usd = (n: number) => `$${n.toLocaleString(locale, { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;
export const priceText = (p: { input: number; output: number }) => t('aiModel.price', { input: usd(p.input), output: usd(p.output) });

/** Kurze Zeile unter einem Modellfeld: Klasse, Preis und ob die Klasse zur Funktion passt */
export function ModelBadge({ model, use }: { model: string; use?: AiUse }) {
  const id = model.trim();
  if (!id) return null;
  const info = modelInfo(id);
  if (!info.tier) return <span className="block text-xs text-zinc-500" data-model-badge="unknown">{t('aiModel.unknown')}</span>;
  const want = use ? AI_USE_TIER[use] : null;
  const weak = want && RANK[info.tier] < RANK[want];
  const heavy = use && info.tier === 'top' && use !== 'planning';
  return (
    <span className="block text-xs text-zinc-500" data-model-badge={info.tier}>
      <TierChip tier={info.tier} guessed={!info.known} />
      {info.price && <> · {priceText(info.price)}</>}
      {weak && <span className="text-amber-700 dark:text-amber-400"> · {t('aiModel.weak', { tier: t(`aiModel.tier.${want}` as MessageKey) })}</span>}
      {heavy && <span className="text-amber-700 dark:text-amber-400"> · {t('aiModel.heavy')}</span>}
    </span>
  );
}

function TierChip({ tier, guessed }: { tier: AiTier; guessed?: boolean }) {
  const tone = { small: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300', medium: 'bg-sky-50 text-sky-800 dark:bg-sky-950 dark:text-sky-300', strong: 'bg-violet-50 text-violet-800 dark:bg-violet-950 dark:text-violet-300', top: 'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-300' }[tier];
  return (
    <span className={`inline-block rounded px-2 py-0.5 font-medium ${tone}`}>
      {t(`aiModel.tier.${tier}` as MessageKey)}
      {guessed ? ` ${t('aiModel.guessed')}` : ''}
    </span>
  );
}

/** Übersicht: welche Klasse für welche Funktion, dazu die abgerufenen (oder bekannten) Modelle mit Daten */
export function ModelGuideSheet({ models, onClose, onPick }: { models: string[] | null; onClose: () => void; onPick?: (id: string) => void }) {
  const list = models?.length ? models : AI_CATALOG.map((e) => e.example);
  return (
    <Sheet open onClose={onClose} title={t('aiModel.title')} wide>
      <div className="space-y-6 text-sm" data-model-guide="">
        <p className="text-zinc-600 dark:text-zinc-400">{t('aiModel.intro')}</p>
        <section>
          <h3 className="mb-2 font-medium">{t('aiModel.byUse')}</h3>
          <ul className="space-y-1">
            {AI_USES.map((u) => (
              <li key={u} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1">{t(`aiAdm.use.${u}` as MessageKey)}</span>
                <TierChip tier={AI_USE_TIER[u]} />
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-zinc-500">{t('aiModel.tiers')}</p>
        </section>
        <section>
          <h3 className="mb-2 font-medium">{models?.length ? t('aiModel.listFetched', { n: models.length }) : t('aiModel.listKnown')}</h3>
          <ul className="space-y-2 sm:hidden" data-model-cards="">
            {list.map((id) => {
              const info = modelInfo(id);
              return (
                <li key={id} className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800" data-model-card={id}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 break-all font-mono text-xs">{id}</span>
                    {info.tier && <TierChip tier={info.tier} guessed={!info.known} />}
                  </div>
                  {info.price && <p className="mt-1 text-xs text-zinc-500">{priceText(info.price)}</p>}
                  <p className="mt-1 text-xs">{info.uses.length ? info.uses.map((u) => t(`aiAdm.use.${u}` as MessageKey)).join(', ') : <span className="text-zinc-500">{t('aiModel.noUses')}</span>}</p>
                </li>
              );
            })}
          </ul>
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full text-left text-sm" data-model-table="">
              <thead className="text-xs text-zinc-500">
                <tr>
                  <th className="py-1 pr-3 font-medium">{t('aiModel.col.model')}</th>
                  <th className="py-1 pr-3 font-medium">{t('aiModel.col.tier')}</th>
                  <th className="py-1 pr-3 font-medium">{t('aiModel.col.price')}</th>
                  <th className="py-1 font-medium">{t('aiModel.col.uses')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {list.map((id) => {
                  const info = modelInfo(id);
                  return (
                    <tr key={id} data-model-row={id}>
                      <td className="py-2 pr-3 align-top">
                        {onPick ? (
                          <button type="button" className="whitespace-nowrap text-left font-mono text-xs hover:underline" onClick={() => onPick(id)}>{id}</button>
                        ) : (
                          <span className="whitespace-nowrap font-mono text-xs">{id}</span>
                        )}
                      </td>
                      <td className="py-2 pr-3 align-top text-xs">{info.tier ? <TierChip tier={info.tier} guessed={!info.known} /> : <span className="text-zinc-500">–</span>}</td>
                      <td className="whitespace-nowrap py-2 pr-3 align-top text-xs">{info.price ? priceText(info.price) : <span className="text-zinc-500">–</span>}</td>
                      <td className="py-2 align-top text-xs">{info.uses.length ? info.uses.map((u) => t(`aiAdm.use.${u}` as MessageKey)).join(', ') : <span className="text-zinc-500">{t('aiModel.noUses')}</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-zinc-500">{t('aiModel.disclaimer')}</p>
        </section>
      </div>
    </Sheet>
  );
}
