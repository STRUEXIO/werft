// Created with tools/generate-symbols.mjs from lucide-react 0.545.0.
import { OctagonAlert, OctagonMinus, OctagonPause, OctagonX, Octagon, Omega, Option, Orbit, Origami } from 'lucide-react';
const symbols = {
  'octagon-alert': OctagonAlert,
  'octagon-minus': OctagonMinus,
  'octagon-pause': OctagonPause,
  'octagon-x': OctagonX,
  'octagon': Octagon,
  'omega': Omega,
  'option': Option,
  'orbit': Orbit,
  'origami': Origami,
};
export default function Glyph({name}: {name: string}) { const Icon = symbols[name as keyof typeof symbols]; return Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null; }
