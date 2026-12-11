/**
 * Plain-English colour names for hex values.
 *
 * Jev judges colour names far better than hex or RGB values (TypeSafe's
 * "model jaggedness" notes), so every colour sent to it goes through here.
 * The names are deliberately coarse: "dark blue", "light warm grey".
 */
import { parseHex, type RGB } from '@/lib/generator/color-utils';

function toHsl({ r, g, b }: RGB): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === rn) h = ((gn - bn) / d) % 6;
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return { h, s, l };
}

const HUES: Array<[number, string]> = [
  [15, 'red'],
  [40, 'orange'],
  [65, 'yellow'],
  [90, 'yellow-green'],
  [150, 'green'],
  [185, 'teal'],
  [200, 'cyan'],
  [250, 'blue'],
  [280, 'indigo'],
  [310, 'purple'],
  [345, 'pink'],
  [360, 'red'],
];

function hueName(h: number): string {
  return HUES.find(([limit]) => h < limit)?.[1] ?? 'red';
}

/** "dark blue", "near-white", "light warm grey", "vivid orange"… */
export function colorName(hex: string): string {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  const { h, s, l } = toHsl(rgb);

  if (l <= 0.06) return 'black';
  if (l >= 0.97) return 'white';
  if (s < 0.12 || (l < 0.15 && s < 0.25)) {
    const tone = s >= 0.04 ? (h >= 20 && h < 200 ? 'warm ' : 'cool ') : '';
    if (l < 0.2) return 'near-black';
    if (l > 0.92) return 'near-white';
    if (l < 0.4) return `dark ${tone}grey`;
    if (l > 0.75) return `light ${tone}grey`;
    return `${tone}grey`;
  }

  const hue = hueName(h);
  // Dark oranges read as brown; light, low-saturation ones as beige.
  if (hue === 'orange' && l < 0.4) return l < 0.22 ? 'dark brown' : 'brown';
  if ((hue === 'orange' || hue === 'yellow') && l > 0.8 && s < 0.6) return 'beige';
  if (hue === 'blue' && l < 0.28) return 'navy blue';

  let lightness = '';
  if (l < 0.2) lightness = 'very dark ';
  else if (l < 0.38) lightness = 'dark ';
  else if (l > 0.88) lightness = 'very light ';
  else if (l > 0.7) lightness = 'light ';

  const vividness = s > 0.75 && l > 0.35 && l < 0.7 ? 'vivid ' : s < 0.35 ? 'muted ' : '';
  return `${lightness}${vividness}${hue}`.trim();
}
