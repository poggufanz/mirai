import {clamp} from './format';

export const drawerWidth = 488;
export const drawerHeight = 400;
export const trayHeight = 184;
export const charcoal = [25, 28, 36] as const;
export const glassTopAlpha = 0.94;
export type RGB = readonly [number, number, number];
export const fallbackTint: RGB = [33, 40, 54];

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

export function paint(tint: RGB, frost: boolean) {
  const color = (rgb: RGB, alpha: number) => 'rgba(' + rgb.join(', ') + ', ' + (frost ? alpha : 0.985) + ')';
  return {top: color(charcoal, glassTopAlpha), bottom: color(tint, 0.96)};
}

// Count the GTK portion once in display pixels. The tray uses the toolkit's
// scale factor but, unlike the Shell actor, has no additional Clutter scale.
export function drawerBudget(monitor: number, bar: number, factor: number, scale: number, shelf: boolean) {
  const available = Math.min(Math.floor(drawerHeight * factor * scale), monitor - bar - 8 * factor);
  return Math.max(1, Math.floor((available - (shelf ? trayHeight * factor : 0)) / scale));
}
