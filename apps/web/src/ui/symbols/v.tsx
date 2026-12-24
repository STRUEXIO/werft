// Created with tools/generate-symbols.mjs from lucide-react 0.545.0.
import { Variable, Vault, VectorSquare, Vegan, VenetianMask, VenusAndMars, Venus, VibrateOff, Vibrate, VideoOff, Videotape, View, Voicemail, Volleyball, Volume1, Volume2, VolumeOff, VolumeX, Volume, Vote } from 'lucide-react';
const symbols = {
  'variable': Variable,
  'vault': Vault,
  'vector-square': VectorSquare,
  'vegan': Vegan,
  'venetian-mask': VenetianMask,
  'venus-and-mars': VenusAndMars,
  'venus': Venus,
  'vibrate-off': VibrateOff,
  'vibrate': Vibrate,
  'video-off': VideoOff,
  'videotape': Videotape,
  'view': View,
  'voicemail': Voicemail,
  'volleyball': Volleyball,
  'volume-1': Volume1,
  'volume-2': Volume2,
  'volume-off': VolumeOff,
  'volume-x': VolumeX,
  'volume': Volume,
  'vote': Vote,
};
export default function Glyph({name}: {name: string}) { const Icon = symbols[name as keyof typeof symbols]; return Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null; }
