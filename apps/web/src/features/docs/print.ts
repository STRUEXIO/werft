import { api } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { t } from '../../i18n/index.js';

/**
 * „Drucken / als PDF sichern“ (Paket P12): der Server liefert das HTML der Seite (aus dem Schema erzeugt, ohne
 * Skripte); es wird kurz als eigener Druckbereich eingehängt, alles andere blendet die Druck-CSS aus
 * (`html.werft-printing` in index.css). Der Browser bietet „Als PDF speichern“ selbst an.
 */
export async function printPage(pageId: string) {
  let data: { title: string; html: string; brand?: { color: string; logo: string | null; footer: string } };
  try {
    data = await api.get<typeof data>(`/api/pages/${pageId}/export?format=html`);
  } catch (err) {
    toast(err instanceof Error ? err.message : t('error.generic'), { kind: 'error' });
    return;
  }
  document.getElementById('werft-print')?.remove();
  const root = document.createElement('div');
  root.id = 'werft-print';
  // 0.309: Corporate Design – Logo und Projektzeile oben, Akzentfarbe für Überschriften, Fußzeile mit Stand
  const brand = data.brand;
  if (brand && /^#[0-9a-f]{6}$/i.test(brand.color)) root.style.setProperty('--print-accent', brand.color);
  if (brand) {
    const head = document.createElement('div');
    head.className = 'werft-print-head';
    const line = document.createElement('span');
    line.textContent = brand.footer;
    head.append(line);
    if (brand.logo?.startsWith('data:image/')) {
      const logo = document.createElement('img');
      logo.src = brand.logo;
      logo.alt = '';
      head.append(logo);
    }
    root.append(head);
  }
  const h = document.createElement('h1');
  h.textContent = data.title;
  const body = document.createElement('div');
  body.className = 'werft-doc';
  body.innerHTML = data.html;
  root.append(h, body);
  document.body.append(root);
  // Bilder erst laden lassen, sonst fehlen sie im Druck
  await Promise.all(
    Array.from(root.querySelectorAll('img')).map((img) => (img.complete ? null : new Promise((r) => ((img.onload = r), (img.onerror = r))))),
  );
  const done = () => {
    document.documentElement.classList.remove('werft-printing');
    root.remove();
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  document.documentElement.classList.add('werft-printing');
  window.print();
  // Manche Browser melden „afterprint“ nicht
  setTimeout(() => document.documentElement.classList.contains('werft-printing') && done(), 60_000);
}
