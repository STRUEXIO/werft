// Created with tools/generate-symbols.mjs from lucide-react 0.545.0.
import { QrCode, Quote } from 'lucide-react';
const symbols = {
  'qr-code': QrCode,
  'quote': Quote,
};
export default function Glyph({name}: {name: string}) { const Icon = symbols[name as keyof typeof symbols]; return Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null; }
