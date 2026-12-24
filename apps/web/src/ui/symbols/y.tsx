// Created with tools/generate-symbols.mjs from lucide-react 0.545.0.
import { Youtube } from 'lucide-react';
const symbols = {
  'youtube': Youtube,
};
export default function Glyph({name}: {name: string}) { const Icon = symbols[name as keyof typeof symbols]; return Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null; }
