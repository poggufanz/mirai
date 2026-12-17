import {clamp} from './format';

export const drawerWidth = 488;
export const drawerHeight = 400;
export const trayHeight = 184;
export const charcoal = [25, 28, 36] as const;
export const glassTopAlpha = 0.94;
export const skyTop = [142, 197, 252] as const;
export const skyBottom = [245, 249, 255] as const;
export const skyDeepTop = [22, 74, 146] as const;
export const skyDeepBottom = [48, 102, 172] as const;
export const pitchBlack = [0, 0, 0] as const;
export const midnightBottom = [24, 35, 60] as const;
export const appearances = ['sky-solid', 'sky-glass', 'sky-deep', 'black', 'glass', 'classic', 'floating'] as const;
export type Appearance = (typeof appearances)[number];
export const mediaArts = ['album', 'planet', 'sky', 'space', 'aurora', 'sunset', 'sakura'] as const;
export type MediaArt = (typeof mediaArts)[number];
export type RGB = readonly [number, number, number];
export const fallbackTint: RGB = [33, 40, 54];

export function normalizeAppearance(value: string): Appearance {
  return appearances.find((style) => style === value) ?? 'sky-solid';
}

export function normalizeMediaArt(value: string): MediaArt {
  return mediaArts.find((art) => art === value) ?? 'album';
}

export function isLightAppearance(style: Appearance) {
  return style === 'sky-glass' || style === 'sky-solid';
}

export function isFrostedAppearance(style: Appearance) {
  return style === 'sky-glass' || style === 'glass';
}

// A small, saturated patch carries more of an album's identity than a white
// border. Weight chroma, ignore transparent pixels and cap each contribution
// so even an entirely white or red image stays dark behind the text.
export function albumTint(
  pixels: Uint8Array,
  width: number,
  height: number,
  stride: number,
  channels: number,
): RGB {
  const sums = [0, 0, 0];
  let total = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * stride + x * channels;
      if (channels === 4 && pixels[i + 3] < 128) continue;
      const r = pixels[i],
        g = pixels[i + 1],
        b = pixels[i + 2];
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      const weight = chroma * chroma;
      total += weight;
      sums[0] += r * weight;
      sums[1] += g * weight;
      sums[2] += b * weight;
    }
  }
  if (total < width * height * 64 || !total) return fallbackTint;
  const min = Math.min(...sums) / total;
  const channel = (i: number) => charcoal[i] + 4 + Math.round(clamp((sums[i] / total - min) * 0.13, 0, 19));
  return [channel(0), channel(1), channel(2)];
}

export function paint(tint: RGB, frost: boolean, style: Appearance = 'glass') {
  const color = (rgb: RGB, alpha: number) => 'rgba(' + rgb.join(', ') + ', ' + alpha + ')';
  if (style === 'sky-glass')
    return {top: color(skyTop, frost ? 0.98 : 0.99), bottom: color(skyBottom, frost ? 0.88 : 0.99)};
  if (style === 'sky-solid') return {top: color(skyTop, 1), bottom: color([246, 250, 255], 1)};
  if (style === 'sky-deep') return {top: color(skyDeepTop, 0.97), bottom: color(skyDeepBottom, 0.98)};
  if (style === 'black') return {top: color(pitchBlack, 1), bottom: color(midnightBottom, 0.985)};
  return {top: color(charcoal, frost ? glassTopAlpha : 0.985), bottom: color(tint, frost ? 0.96 : 0.985)};
}

export function barPaint(style: Appearance, frost: boolean): {
  fill: readonly [number, number, number, number];
  stroke: readonly [number, number, number, number];
} {
  const rgba = (rgb: RGB, alpha: number): readonly [number, number, number, number] => [
    rgb[0] / 255,
    rgb[1] / 255,
    rgb[2] / 255,
    alpha,
  ];
  if (style === 'sky-glass') return {fill: rgba(skyTop, 0.98), stroke: [1, 1, 1, 0.45]};
  if (style === 'sky-solid') return {fill: rgba(skyTop, 1), stroke: [1, 1, 1, 0.45]};
  if (style === 'sky-deep') return {fill: rgba(skyDeepTop, 0.97), stroke: [0.78, 0.89, 1, 0.24]};
  if (style === 'black') return {fill: rgba(pitchBlack, 1), stroke: [0.75, 0.83, 1, 0.22]};
  return {
    fill: rgba(charcoal, style === 'glass' ? (frost ? glassTopAlpha : 0.985) : 1),
    stroke: [0.75, 0.83, 1, 0.18],
  };
}

// Count the GTK portion once in display pixels. The tray uses the toolkit's
// scale factor but, unlike the Shell actor, has no additional Clutter scale.
export function drawerBudget(monitor: number, bar: number, factor: number, scale: number, shelf: boolean) {
  const available = Math.min(Math.floor(drawerHeight * factor * scale), monitor - bar - 8 * factor);
  return Math.max(1, Math.floor((available - (shelf ? trayHeight * factor : 0)) / scale));
}
