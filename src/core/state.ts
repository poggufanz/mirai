import type {Page} from './pages';
export type HudKind = 'volume' | 'brightness' | 'battery' | 'notification' | 'keyboard';
export type Tab = Page;
export type View = Tab | HudKind | 'idle' | 'media' | 'focus';
const states = [
  'live',
  'idle',
  'media',
  'expanded',
  'volume',
  'brightness',
  'battery',
  'notification',
  'shelf',
] as const;
export type Debug = (typeof states)[number];

export function normalizeState(value: string): Debug {
  return states.find((s) => s === value) ?? 'live';
}

export function view(s: {
  debug: Debug;
  tab: Tab | null;
  hud: HudKind | null;
  media: boolean;
  focus: boolean;
}): View {
  if (s.debug !== 'live') return s.debug;
  return s.hud ?? s.tab ?? (s.focus ? 'focus' : s.media ? 'media' : 'idle');
}

export type Power = {state: number; percent: number; seconds?: number};
export type PeripheralBattery = {path: string; name: string; icon: string; percent: number; state: number};
export function peripheralIcon(type: number) {
  switch (type) {
    case 5:
      return 'input-mouse-symbolic';
    case 6:
      return 'input-keyboard-symbolic';
    case 11:
      return 'input-gaming-symbolic';
    case 12:
      return 'input-tablet-symbolic';
    case 17:
    case 18:
    case 19:
    case 20:
      return 'audio-headphones-symbolic';
    default:
      return 'bluetooth-active-symbolic';
  }
}
export function isAppMuted(appName: string, title: string, mutedList: string) {
  const tokens = mutedList
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!tokens.length) return false;
  const app = appName.toLowerCase();
  const heading = title.toLowerCase();
  return tokens.some((token) => (app && app.includes(token)) || (heading && heading.includes(token)));
}
export function batteryEvent(prev: Power | undefined, now: Power) {
  return (
    !!prev &&
    (prev.state !== now.state ||
      (now.state === 2 && [20, 10, 5].some((n) => prev.percent > n && now.percent <= n)))
  );
}

export function selectPlayer<T extends {playing: boolean; order: number}>(players: T[]): T | undefined {
  return players.sort((a, b) => Number(b.playing) - Number(a.playing) || b.order - a.order)[0];
}

export function needsMediaClock(input: {
  hidden: boolean;
  debug: Debug;
  state: View;
  mediaEnabled: boolean;
  compactLyrics: boolean;
  lyricsEnabled: boolean;
  hasLyrics?: boolean;
}) {
  if (input.hidden || input.debug !== 'live' || !input.mediaEnabled) return false;
  if (input.state === 'expanded') return true;
  return input.state === 'media' && input.compactLyrics && input.lyricsEnabled && (input.hasLyrics ?? true);
}
