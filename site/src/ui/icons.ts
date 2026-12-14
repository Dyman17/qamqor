// Phosphor Icons (MIT, https://phosphoricons.com) via @phosphor-icons/core: ONE weight (regular) for the whole site, bundled at build, no runtime CDN.
// Only the icons below are imported. Add a name here to use another one.
import i_map_trifold from '@phosphor-icons/core/assets/regular/map-trifold.svg?raw';
import i_cow from '@phosphor-icons/core/assets/regular/cow.svg?raw';
import i_bell_ringing from '@phosphor-icons/core/assets/regular/bell-ringing.svg?raw';
import i_tag from '@phosphor-icons/core/assets/regular/tag.svg?raw';
import i_gear_six from '@phosphor-icons/core/assets/regular/gear-six.svg?raw';
import i_magnifying_glass from '@phosphor-icons/core/assets/regular/magnifying-glass.svg?raw';
import i_plus from '@phosphor-icons/core/assets/regular/plus.svg?raw';
import i_minus from '@phosphor-icons/core/assets/regular/minus.svg?raw';
import i_x from '@phosphor-icons/core/assets/regular/x.svg?raw';
import i_check_circle from '@phosphor-icons/core/assets/regular/check-circle.svg?raw';
import i_warning from '@phosphor-icons/core/assets/regular/warning.svg?raw';
import i_warning_circle from '@phosphor-icons/core/assets/regular/warning-circle.svg?raw';
import i_wifi_slash from '@phosphor-icons/core/assets/regular/wifi-slash.svg?raw';
import i_cloud_slash from '@phosphor-icons/core/assets/regular/cloud-slash.svg?raw';
import i_crosshair_simple from '@phosphor-icons/core/assets/regular/crosshair-simple.svg?raw';
import i_corners_out from '@phosphor-icons/core/assets/regular/corners-out.svg?raw';
import i_stack from '@phosphor-icons/core/assets/regular/stack.svg?raw';
import i_caret_down from '@phosphor-icons/core/assets/regular/caret-down.svg?raw';
import i_arrow_down from '@phosphor-icons/core/assets/regular/arrow-down.svg?raw';
import i_plant from '@phosphor-icons/core/assets/regular/plant.svg?raw';

import i_speaker_high from '@phosphor-icons/core/assets/regular/speaker-high.svg?raw';
import i_vibrate from '@phosphor-icons/core/assets/regular/vibrate.svg?raw';
import i_heartbeat from '@phosphor-icons/core/assets/regular/heartbeat.svg?raw';
import i_pencil_simple from '@phosphor-icons/core/assets/regular/pencil-simple.svg?raw';
import i_trash from '@phosphor-icons/core/assets/regular/trash.svg?raw';
import i_arrow_u_up_left from '@phosphor-icons/core/assets/regular/arrow-u-up-left.svg?raw';
import i_check from '@phosphor-icons/core/assets/regular/check.svg?raw';
import i_clock from '@phosphor-icons/core/assets/regular/clock.svg?raw';
import i_cpu from '@phosphor-icons/core/assets/regular/cpu.svg?raw';
import i_house_simple from '@phosphor-icons/core/assets/regular/house-simple.svg?raw';
import i_polygon from '@phosphor-icons/core/assets/regular/polygon.svg?raw';
import i_user from '@phosphor-icons/core/assets/regular/user.svg?raw';
import i_sign_out from '@phosphor-icons/core/assets/regular/sign-out.svg?raw';
import i_list from '@phosphor-icons/core/assets/regular/list.svg?raw';
import i_wifi_high from '@phosphor-icons/core/assets/regular/wifi-high.svg?raw';
import i_info from '@phosphor-icons/core/assets/regular/info.svg?raw';
import i_shield_check from '@phosphor-icons/core/assets/regular/shield-check.svg?raw';
import i_arrow_right from '@phosphor-icons/core/assets/regular/arrow-right.svg?raw';
import i_arrow_left from '@phosphor-icons/core/assets/regular/arrow-left.svg?raw';
import i_dots_three from '@phosphor-icons/core/assets/regular/dots-three.svg?raw';
import i_map_pin from '@phosphor-icons/core/assets/regular/map-pin.svg?raw';
import i_broadcast from '@phosphor-icons/core/assets/regular/broadcast.svg?raw';
import i_battery_low from '@phosphor-icons/core/assets/regular/battery-low.svg?raw';
import i_key from '@phosphor-icons/core/assets/regular/key.svg?raw';
import i_copy from '@phosphor-icons/core/assets/regular/copy.svg?raw';
import i_cell_tower from '@phosphor-icons/core/assets/regular/cell-tower.svg?raw';
import i_cell_signal_full from '@phosphor-icons/core/assets/regular/cell-signal-full.svg?raw';
import i_clock_countdown from '@phosphor-icons/core/assets/regular/clock-countdown.svg?raw';

const RAW: Record<string, string> = {
  'cpu': i_cpu,
  'clock': i_clock,
  'arrow-u-up-left': i_arrow_u_up_left,
  'check': i_check,
  'pencil-simple': i_pencil_simple,
  'trash': i_trash,
  'speaker-high': i_speaker_high,
  'vibrate': i_vibrate,
  'heartbeat': i_heartbeat,
  'map-trifold': i_map_trifold,
  'cow': i_cow,
  'bell-ringing': i_bell_ringing,
  'tag': i_tag,
  'gear-six': i_gear_six,
  'magnifying-glass': i_magnifying_glass,
  'plus': i_plus,
  'minus': i_minus,
  'x': i_x,
  'check-circle': i_check_circle,
  'warning': i_warning,
  'warning-circle': i_warning_circle,
  'wifi-slash': i_wifi_slash,
  'cloud-slash': i_cloud_slash,
  'crosshair-simple': i_crosshair_simple,
  'corners-out': i_corners_out,
  'stack': i_stack,
  'caret-down': i_caret_down,
  'arrow-down': i_arrow_down,
  'plant': i_plant,
  'house-simple': i_house_simple,
  'polygon': i_polygon,
  'user': i_user,
  'sign-out': i_sign_out,
  'list': i_list,
  'wifi-high': i_wifi_high,
  'info': i_info,
  'shield-check': i_shield_check,
  'arrow-right': i_arrow_right,
  'arrow-left': i_arrow_left,
  'dots-three': i_dots_three,
  'map-pin': i_map_pin,
  'broadcast': i_broadcast,
  'battery-low': i_battery_low,
  'key': i_key,
  'copy': i_copy,
  'cell-tower': i_cell_tower,
  'cell-signal-full': i_cell_signal_full,
  'clock-countdown': i_clock_countdown,
};

/** The inner shapes of a Phosphor svg (everything between <svg ...> and </svg>). */
const inner = (svg: string): string => svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>[\s\S]*$/, '');
const PATHS: Record<string, string> = Object.fromEntries(Object.entries(RAW).map(([k, v]) => [k, inner(v)]));

export type IconName = keyof typeof PATHS;

export function icon(name: string, size = 24, cls = ''): string {
  const d = PATHS[name];
  if (!d) throw new Error(`unknown icon ${name}`);
  return `<svg class="icon ${cls}" width="${size}" height="${size}" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" focusable="false">${d}</svg>`;
}
