// Created with tools/generate-symbols.mjs from lucide-react 0.545.0.
import { Kanban, Kayak, KeyRound, KeySquare, Key, KeyboardMusic, KeyboardOff, Keyboard } from 'lucide-react';
const symbols = {
  'kanban': Kanban,
  'kayak': Kayak,
  'key-round': KeyRound,
  'key-square': KeySquare,
  'key': Key,
  'keyboard-music': KeyboardMusic,
  'keyboard-off': KeyboardOff,
  'keyboard': Keyboard,
};
export default function Glyph({name}: {name: string}) { const Icon = symbols[name as keyof typeof symbols]; return Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null; }
