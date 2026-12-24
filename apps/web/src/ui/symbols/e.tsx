// Created with tools/generate-symbols.mjs from lucide-react 0.545.0.
import { EarOff, Ear, EarthLock, Earth, Eclipse, EggFried, EggOff, Egg, EllipsisVertical, Ellipsis, EqualApproximately, EqualNot, Equal, Eraser, EthernetPort, Euro, EvCharger, Expand, ExternalLink, EyeClosed, EyeOff, Eye } from 'lucide-react';
const symbols = {
  'ear-off': EarOff,
  'ear': Ear,
  'earth-lock': EarthLock,
  'earth': Earth,
  'eclipse': Eclipse,
  'egg-fried': EggFried,
  'egg-off': EggOff,
  'egg': Egg,
  'ellipsis-vertical': EllipsisVertical,
  'ellipsis': Ellipsis,
  'equal-approximately': EqualApproximately,
  'equal-not': EqualNot,
  'equal': Equal,
  'eraser': Eraser,
  'ethernet-port': EthernetPort,
  'euro': Euro,
  'ev-charger': EvCharger,
  'expand': Expand,
  'external-link': ExternalLink,
  'eye-closed': EyeClosed,
  'eye-off': EyeOff,
  'eye': Eye,
};
export default function Glyph({name}: {name: string}) { const Icon = symbols[name as keyof typeof symbols]; return Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null; }
