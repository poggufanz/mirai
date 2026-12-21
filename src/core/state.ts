import type {Page} from './pages';
export type HudKind =
  | 'volume'
  | 'brightness'
  | 'keyboard-backlight'
  | 'microphone'
  | 'battery'
  | 'bluetooth'
  | 'notification'
  | 'keyboard';
export type Tab = Page;
export type View = Tab | HudKind | 'idle' | 'media' | 'focus' | 'meeting';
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
  meeting?: boolean;
}): View {
  if (s.debug !== 'live') return s.debug;
  return s.hud ?? s.tab ?? (s.focus ? 'focus' : s.meeting ? 'meeting' : s.media ? 'media' : 'idle');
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

export type PrivacyHideReason = 'none' | 'manual' | 'capture' | 'share';

export function privacyHideReason(input: {
  hideCapture: boolean;
  hideShare: boolean;
  privacyMode: boolean;
  screenshotVisible: boolean;
  recordingActive: boolean;
  sharingActive: boolean;
}): PrivacyHideReason {
  if (input.privacyMode) return 'manual';
  if (input.hideCapture && (input.screenshotVisible || input.recordingActive)) return 'capture';
  if (input.hideShare && input.sharingActive) return 'share';
  return 'none';
}

export function shouldHideForPrivacy(input: {
  hideCapture: boolean;
  hideShare: boolean;
  privacyMode: boolean;
  screenshotVisible: boolean;
  recordingActive: boolean;
  sharingActive: boolean;
}) {
  return privacyHideReason(input) !== 'none';
}

export function needsAudioSpectrum(input: {
  playing: boolean;
  enabled: boolean;
  hidden: boolean;
  saving: boolean;
  motion: boolean;
  debug: Debug;
  wavesVisible: boolean;
  transientHud: boolean;
  compactLyricsVisible: boolean;
  ringVisible: boolean;
}) {
  if (!input.playing || !input.enabled || input.hidden || input.saving || !input.motion || input.debug !== 'live')
    return false;
  if (input.wavesVisible) return true;
  return input.transientHud && !input.compactLyricsVisible && !input.ringVisible;
}

const streamAliases: Record<string, string[]> = {
  chromium: ['chromium', 'chrome', 'google-chrome'],
  chrome: ['chrome', 'chromium', 'google-chrome'],
  firefox: ['firefox', 'mozilla'],
  vlc: ['vlc'],
  spotify: ['spotify'],
  mpv: ['mpv'],
  rhythmbox: ['rhythmbox'],
  amberol: ['amberol'],
  lollypop: ['lollypop'],
  elisa: ['elisa'],
};

function normalizePlayerToken(raw: string) {
  return raw
    .toLowerCase()
    .replace(/^org\.mpris\.mediaplayer2\./, '')
    .replace(/\.instance\d+$/, '')
    .replace(/\.desktop$/, '')
    .trim();
}

export function matchAppStream(
  source: string,
  identity: string,
  streams: {id: number; appId: string; name: string; description: string}[],
): number | undefined {
  const tokens = new Set<string>();
  for (const raw of [source, identity]) {
    const clean = normalizePlayerToken(raw);
    if (!clean) continue;
    tokens.add(clean);
    const tail = clean.split('.').pop();
    if (tail && tail.length >= 3) tokens.add(tail);
    for (const [key, list] of Object.entries(streamAliases)) {
      if (clean === key || clean.includes(key)) for (const alias of list) tokens.add(alias);
    }
  }
  if (!tokens.size || !streams.length) return undefined;
  let bestId: number | undefined;
  let bestScore = 0;
  for (const stream of streams) {
    const fields = [stream.appId, stream.name, stream.description].map(normalizePlayerToken).filter(Boolean);
    let score = 0;
    for (const token of tokens) {
      for (const field of fields) {
        if (field === token) score = Math.max(score, 3);
        else if (field.startsWith(token) || token.startsWith(field)) score = Math.max(score, 2);
        else if (token.length >= 3 && (field.includes(token) || (field.length >= 3 && token.includes(field))))
          score = Math.max(score, 1);
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestId = stream.id;
    }
  }
  return bestScore > 0 ? bestId : undefined;
}
