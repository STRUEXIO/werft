// Created with tools/generate-symbols.mjs from lucide-react 0.545.0.
import { Navigation2Off, Navigation2, NavigationOff, Navigation, Network, Newspaper, Nfc, NonBinary, NotebookPen, NotebookTabs, NotebookText, Notebook, NotepadTextDashed, NotepadText, NutOff, Nut } from 'lucide-react';
const symbols = {
  'navigation-2-off': Navigation2Off,
  'navigation-2': Navigation2,
  'navigation-off': NavigationOff,
  'navigation': Navigation,
  'network': Network,
  'newspaper': Newspaper,
  'nfc': Nfc,
  'non-binary': NonBinary,
  'notebook-pen': NotebookPen,
  'notebook-tabs': NotebookTabs,
  'notebook-text': NotebookText,
  'notebook': Notebook,
  'notepad-text-dashed': NotepadTextDashed,
  'notepad-text': NotepadText,
  'nut-off': NutOff,
  'nut': Nut,
};
export default function Glyph({name}: {name: string}) { const Icon = symbols[name as keyof typeof symbols]; return Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null; }
