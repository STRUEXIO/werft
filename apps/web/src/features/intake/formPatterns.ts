import type { FormField } from '@werft/contracts';
import { language } from '../../i18n/index.js';

/**
 * Formularmuster (Entwicklerbericht G03 „Erste vier Formulare“, ADR 0099): jeweils nur die wirklich nötigen Fragen.
 * Muster legen wie jedes neue Formular nur einen ENTWURF an – geöffnet wird erst nach Prüfung.
 */
export interface FormPattern {
  key: 'workshop' | 'helfer' | 'briefing' | 'service';
  title: string;
  intro: string;
  confirm: string;
  /** E-Mail-Adresse bestätigen lassen (öffentliche Anmeldungen) */
  verifyEmail: boolean;
  fields: FormField[];
}

const NAME: FormField = { key: 'name', label: 'Name', kind: 'text', required: true, role: 'name' };
const EMAIL: FormField = { key: 'email', label: 'E-Mail-Adresse', kind: 'email', required: true, role: 'email' };
const PRIVACY: FormField = { key: 'datenschutz', label: 'Ich habe die Datenschutzhinweise gelesen', kind: 'check', required: true };

const DE: FormPattern[] = [
  {
    key: 'workshop',
    title: 'Workshop anfragen',
    intro: 'Erzähl uns kurz, was ihr vorhabt – wir melden uns mit einem Vorschlag.',
    confirm: 'Danke! Wir melden uns innerhalb von drei Werktagen.',
    verifyEmail: false,
    fields: [
      { key: 'thema', label: 'Thema oder Wunsch', kind: 'text', required: true, role: 'subject' },
      { key: 'gruppe', label: 'Für wen?', kind: 'choice', required: true, options: ['Schulklasse', 'Verein', 'Unternehmen', 'Privat'] },
      { key: 'personen', label: 'Wie viele Teilnehmende?', kind: 'number', required: false, min: 1, max: 500 },
      { key: 'zeitraum', label: 'Wunschtermin oder Zeitraum', kind: 'text', required: false },
      NAME,
      EMAIL,
      PRIVACY,
    ],
  },
  {
    key: 'helfer',
    title: 'Als Helferin oder Helfer anmelden',
    intro: 'Schön, dass du mithilfst! Wähle, wann du kannst – die Einteilung bekommst du rechtzeitig.',
    confirm: 'Danke für deine Anmeldung! Auf deiner Statusseite siehst du, wann wir dich eingeteilt haben.',
    verifyEmail: true,
    fields: [
      NAME,
      EMAIL,
      { key: 'telefon', label: 'Telefon für kurzfristige Absprachen', kind: 'phone', required: false },
      { key: 'zeiten', label: 'Wann kannst du?', kind: 'multi', required: true, options: ['Aufbau', 'Vormittag', 'Nachmittag', 'Abend', 'Abbau'] },
      { key: 'aufgaben', label: 'Was machst du gern?', kind: 'multi', required: false, options: ['Kasse', 'Getränke', 'Essen', 'Kinderprogramm', 'Technik', 'Egal'] },
      { key: 'hinweis', label: 'Möchtest du uns noch etwas sagen?', kind: 'long', required: false },
      PRIVACY,
    ],
  },
  {
    key: 'briefing',
    title: 'Kreativbriefing',
    intro: 'Je klarer das Briefing, desto schneller der erste Entwurf. Was du noch nicht weißt, lass einfach leer.',
    confirm: 'Danke! Wir melden uns mit Rückfragen oder einem Zeitplan.',
    verifyEmail: false,
    fields: [
      { key: 'projekt', label: 'Was soll entstehen?', kind: 'text', required: true, role: 'subject' },
      { key: 'kanal', label: 'Wo wird es eingesetzt?', kind: 'multi', required: false, options: ['Druck', 'Website', 'Social Media', 'Präsentation', 'Video'] },
      { key: 'ziel', label: 'Ziel und Zielgruppe', kind: 'long', required: true },
      { key: 'termin', label: 'Bis wann brauchst du es?', kind: 'date', required: false },
      { key: 'budget', label: 'Budgetrahmen in Euro', kind: 'number', required: false, min: 0 },
      { key: 'material', label: 'Vorhandenes Material (Logo, Texte, Bilder)', kind: 'file', required: false },
      NAME,
      EMAIL,
    ],
  },
  {
    key: 'service',
    title: 'Interne Serviceanfrage',
    intro: 'Für Anliegen an das Team – Technik, Räume, Material. Dringendes bitte zusätzlich telefonisch.',
    confirm: 'Danke! Den Stand siehst du auf deiner Statusseite.',
    verifyEmail: false,
    fields: [
      { key: 'anliegen', label: 'Worum geht es?', kind: 'text', required: true, role: 'subject' },
      { key: 'art', label: 'Bereich', kind: 'choice', required: true, options: ['Technik', 'Raum', 'Material', 'Sonstiges'] },
      { key: 'ort', label: 'Raum oder Ort', kind: 'text', required: false, showIf: { key: 'art', values: ['Technik', 'Raum'] } },
      { key: 'dringlichkeit', label: 'Wie dringend?', kind: 'choice', required: true, options: ['Heute', 'Diese Woche', 'Hat Zeit'] },
      { key: 'beschreibung', label: 'Beschreibung', kind: 'long', required: false },
      NAME,
      { key: 'email', label: 'E-Mail-Adresse (für Rückfragen)', kind: 'email', required: false, role: 'email' },
    ],
  },
];

const NAME_EN: FormField = { key: 'name', label: 'Name', kind: 'text', required: true, role: 'name' };
const EMAIL_EN: FormField = { key: 'email', label: 'Email address', kind: 'email', required: true, role: 'email' };
const PRIVACY_EN: FormField = { key: 'datenschutz', label: 'I have read the privacy notice', kind: 'check', required: true };

/** English patterns – same field keys as German (rules and imports refer to keys, not labels) */
const EN: FormPattern[] = [
  {
    key: 'workshop',
    title: 'Request a workshop',
    intro: 'Tell us briefly what you have in mind – we will get back to you with a proposal.',
    confirm: 'Thank you! We will get back to you within three working days.',
    verifyEmail: false,
    fields: [
      { key: 'thema', label: 'Topic or wish', kind: 'text', required: true, role: 'subject' },
      { key: 'gruppe', label: 'For whom?', kind: 'choice', required: true, options: ['School class', 'Association', 'Company', 'Private'] },
      { key: 'personen', label: 'How many participants?', kind: 'number', required: false, min: 1, max: 500 },
      { key: 'zeitraum', label: 'Preferred date or period', kind: 'text', required: false },
      NAME_EN,
      EMAIL_EN,
      PRIVACY_EN,
    ],
  },
  {
    key: 'helfer',
    title: 'Sign up as a helper',
    intro: 'Great that you want to help! Choose when you can – you will get your schedule in good time.',
    confirm: 'Thank you for signing up! Your status page shows when we have scheduled you.',
    verifyEmail: true,
    fields: [
      NAME_EN,
      EMAIL_EN,
      { key: 'telefon', label: 'Phone for short-notice coordination', kind: 'phone', required: false },
      { key: 'zeiten', label: 'When can you help?', kind: 'multi', required: true, options: ['Setup', 'Morning', 'Afternoon', 'Evening', 'Teardown'] },
      { key: 'aufgaben', label: 'What do you like doing?', kind: 'multi', required: false, options: ['Cash desk', 'Drinks', 'Food', 'Kids program', 'Technology', 'Anything'] },
      { key: 'hinweis', label: 'Anything else you would like to tell us?', kind: 'long', required: false },
      PRIVACY_EN,
    ],
  },
  {
    key: 'briefing',
    title: 'Creative briefing',
    intro: 'The clearer the briefing, the faster the first draft. Just leave empty what you do not know yet.',
    confirm: 'Thank you! We will get back to you with questions or a schedule.',
    verifyEmail: false,
    fields: [
      { key: 'projekt', label: 'What should be created?', kind: 'text', required: true, role: 'subject' },
      { key: 'kanal', label: 'Where will it be used?', kind: 'multi', required: false, options: ['Print', 'Website', 'Social media', 'Presentation', 'Video'] },
      { key: 'ziel', label: 'Goal and target audience', kind: 'long', required: true },
      { key: 'termin', label: 'By when do you need it?', kind: 'date', required: false },
      { key: 'budget', label: 'Budget range in euros', kind: 'number', required: false, min: 0 },
      { key: 'material', label: 'Existing material (logo, texts, images)', kind: 'file', required: false },
      NAME_EN,
      EMAIL_EN,
    ],
  },
  {
    key: 'service',
    title: 'Internal service request',
    intro: 'For requests to the team – technology, rooms, material. Please also call for anything urgent.',
    confirm: 'Thank you! You can see the status on your status page.',
    verifyEmail: false,
    fields: [
      { key: 'anliegen', label: 'What is it about?', kind: 'text', required: true, role: 'subject' },
      { key: 'art', label: 'Area', kind: 'choice', required: true, options: ['Technology', 'Room', 'Material', 'Other'] },
      { key: 'ort', label: 'Room or place', kind: 'text', required: false, showIf: { key: 'art', values: ['Technology', 'Room'] } },
      { key: 'dringlichkeit', label: 'How urgent?', kind: 'choice', required: true, options: ['Today', 'This week', 'Can wait'] },
      { key: 'beschreibung', label: 'Description', kind: 'long', required: false },
      NAME_EN,
      { key: 'email', label: 'Email address (for questions)', kind: 'email', required: false, role: 'email' },
    ],
  },
];

/** Patterns in the active interface language (they only create drafts – the text is edited before opening) */
export const FORM_PATTERNS: FormPattern[] = language === 'de' ? DE : EN;
