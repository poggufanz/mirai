export function formatTime(seconds: number) {
  const n = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0');
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}

export function geometry(left: number, monitorWidth: number, target: number, scale: number) {
  const width = Math.floor(Math.min(target, (monitorWidth - 16) / scale));
  return {width, x: Math.round(left + (monitorWidth - width * scale) / 2)};
}

export function metadata(values: Record<string, unknown>) {
  const text = (key: string) => (typeof values[key] === 'string' ? values[key].trim() : '');
  const artists = values['xesam:artist'];
  return {
    title: text('xesam:title') || 'Untitled',
    artist:
      (Array.isArray(artists) && artists.filter((a) => typeof a === 'string').join(' · ')) ||
      'Unknown artist',
    track: text('mpris:trackid'),
    art: text('mpris:artUrl'),
    length: clamp(Number(values['mpris:length']) / 1e6, 0, Number.MAX_SAFE_INTEGER),
  };
}

// Native panel text follows Shell's font and scale, independently of the card.
export function notchWidth(requested: number, clock: number, side: number, scale: number) {
  return Math.max(requested, Math.ceil((clock + 2 * side) / scale));
}

export function compactLyricMaxSide(monitorWidth: number, clockWidth: number, factor: number, expand: boolean) {
  if (!expand) return 170;
  const safe = Math.floor((monitorWidth * 0.68 - clockWidth) / (2 * Math.max(1, factor)));
  return Math.max(170, Math.min(380, safe));
}
