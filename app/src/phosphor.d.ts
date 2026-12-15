// Per-icon deep imports keep the bundle small (no tree-shaking of the package barrel in Metro).
// The package ships types only for its barrel, so declare the few icons used here.
declare module 'phosphor-react-native/lib/module/icons/*' {
  import type { Icon } from 'phosphor-react-native';
  export const Gear: Icon;
  export const CaretUp: Icon;
  export const CaretDown: Icon;
  export const ArrowLeft: Icon;
  export const MapTrifold: Icon;
  export const Cow: Icon;
  export const Bell: Icon;
  export const Broadcast: Icon;
  export const Check: Icon;
  export const CheckCircle: Icon;
  export const CheckSquare: Icon;
  export const Square: Icon;
  export const ArrowRight: Icon;
  export const ArrowUUpLeft: Icon;
  export const ArrowsLeftRight: Icon;
  export const WarningCircle: Icon;
  export const Plus: Icon;
  export const Minus: Icon;
  export const Crosshair: Icon;
  export const CaretRight: Icon;
  export const X: Icon;
  export const MagnifyingGlass: Icon;
  export const Eye: Icon;
  export const EyeSlash: Icon;
  export const Barn: Icon;
  export const Info: Icon;
  export const Warning: Icon;
  export const CloudSlash: Icon;
  export const GearSix: Icon;
  export const SpeakerHigh: Icon;
  export const BellRinging: Icon;
  export const Vibrate: Icon;
  export const LinkBreak: Icon;
  export const PencilSimple: Icon;
  export const Database: Icon;
  export const UserCircle: Icon;
  export const CaretLeft: Icon;
}
