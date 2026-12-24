import type { ReactNode } from 'react';
import { t } from '../../i18n/index.js';

/** Einstellungsbereiche; optional mit Symbol und kurzer Erklärung (0.154, Administration) */
export function SettingsNav({ value, onChange, items }: { value: string; onChange: (v: string) => void; items: (string[] | [string, string, ReactNode?, string?])[] }) {
  return (
    <nav
      aria-label={t('admin.sections')}
      className="relative flex gap-1 overflow-x-auto rounded-xl border border-zinc-200 bg-white p-2 md:flex-col dark:border-zinc-700 dark:bg-zinc-900"
    >
      {items.map(([id, title, icon, hint]) => (
        <button
          key={id as string}
          type="button"
          aria-current={value === id ? 'page' : undefined}
          onClick={() => onChange(id as string)}
          className="flex min-h-11 shrink-0 items-start gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-left text-sm hover:bg-zinc-50 aria-[current=page]:bg-zinc-100 aria-[current=page]:font-semibold md:whitespace-normal dark:hover:bg-zinc-800 dark:aria-[current=page]:bg-zinc-800"
          data-settings-nav={id as string}
        >
          {icon && <span className="mt-0.5 shrink-0 text-zinc-500">{icon}</span>}
          <span className="min-w-0">
            {title as string}
            {hint && (
              <span aria-hidden className="hidden text-xs font-normal text-zinc-500 md:block">
                {hint as string}
              </span>
            )}
          </span>
        </button>
      ))}
    </nav>
  );
}
