// Created with tools/generate-symbols.mjs from lucide-react 0.545.0.
import { IceCreamBowl, IceCreamCone, IdCardLanyard, IdCard, ImageDown, ImageMinus, ImageOff, ImagePlay, ImagePlus, ImageUp, ImageUpscale, Images, Import, IndianRupee, Infinity, Info, InspectionPanel, Instagram, Italic, IterationCcw, IterationCw } from 'lucide-react';
const symbols = {
  'ice-cream-bowl': IceCreamBowl,
  'ice-cream-cone': IceCreamCone,
  'id-card-lanyard': IdCardLanyard,
  'id-card': IdCard,
  'image-down': ImageDown,
  'image-minus': ImageMinus,
  'image-off': ImageOff,
  'image-play': ImagePlay,
  'image-plus': ImagePlus,
  'image-up': ImageUp,
  'image-upscale': ImageUpscale,
  'images': Images,
  'import': Import,
  'indian-rupee': IndianRupee,
  'infinity': Infinity,
  'info': Info,
  'inspection-panel': InspectionPanel,
  'instagram': Instagram,
  'italic': Italic,
  'iteration-ccw': IterationCcw,
  'iteration-cw': IterationCw,
};
export default function Glyph({name}: {name: string}) { const Icon = symbols[name as keyof typeof symbols]; return Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null; }
