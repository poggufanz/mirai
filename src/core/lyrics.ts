export type LyricWord = {at: number; text: string};
export type Lyric = {at: number; text: string; words?: LyricWord[]};

const lineTag = /\[(\d+):([0-5]\d(?:[.:]\d+)?)\]/g;
const wordTag = /<(\d+):([0-5]\d(?:[.:]\d+)?)>/g;

function parseTime(min: string, sec: string) {
  return Number(min) * 60 + Number(sec.replace(':', '.'));
}

function parseWords(body: string, lineAt: number): LyricWord[] | undefined {
  const tags = [...body.matchAll(wordTag)].slice(0, 64);
  if (!tags.length) return undefined;
  const words: LyricWord[] = [];
  const lead = body.slice(0, tags[0].index).trim();
  if (lead) words.push({at: lineAt, text: lead});
  for (let i = 0; i < tags.length && words.length < 64; i++) {
    const start = (tags[i].index ?? 0) + tags[i][0].length;
    const end = i + 1 < tags.length ? (tags[i + 1].index ?? body.length) : body.length;
    const chunk = body.slice(start, end).trim();
    if (chunk) words.push({at: parseTime(tags[i][1], tags[i][2]), text: chunk});
  }
  return words.length ? words : undefined;
}

export function parseLyrics(raw: string): Lyric[] {
  const result: Lyric[] = [];
  const bounded = raw.length > 262144 ? raw.slice(0, 262144) : raw;
  const lines = bounded.split(/\r?\n/);
  const maxLines = Math.min(lines.length, 4000);
  for (let li = 0; li < maxLines && result.length < 3000; li++) {
    const line = lines[li];
    const matches = [...line.matchAll(lineTag)].slice(0, 16);
    if (!matches.length) continue;
    const body = line.replace(lineTag, '').trim();
    const text = body.replace(wordTag, '').replace(/\s+/g, ' ').trim().slice(0, 500);
    const firstAt = parseTime(matches[0][1], matches[0][2]);
    const baseWords = parseWords(body, firstAt);
    for (let mi = 0; mi < matches.length && result.length < 3000; mi++) {
      const at = mi === 0 ? firstAt : parseTime(matches[mi][1], matches[mi][2]);
      if (!baseWords) {
        result.push({at, text});
      } else {
        const delta = at - firstAt;
        const words = delta === 0 ? baseWords : baseWords.map((w) => ({at: w.at + delta, text: w.text}));
        result.push({at, text, words});
      }
    }
  }
  return result.sort((a, b) => a.at - b.at).slice(0, 3000);
}

export function lyricIndex(lines: Lyric[], position: number) {
  let lo = 0,
    hi = lines.length;
  while (lo < hi) {
    const middle = Math.floor((lo + hi) / 2);
    if (lines[middle].at <= position) lo = middle + 1;
    else hi = middle;
  }
  return lo - 1;
}

function tokenWeight(word: string) {
  const core = word.replace(/[^\p{L}\p{N}]/gu, '');
  let weight = Math.max(1.2, Math.sqrt(Math.max(1, core.length)) * 1.45);
  if (/[,;:]$/.test(word)) weight += 1.4;
  else if (/[.!?…]$/.test(word)) weight += 2.2;
  return weight;
}

const karaokeCache = new WeakMap<Lyric, {tokens: string[]; weights: number[]; total: number}>();

function karaokeTokens(line: Lyric) {
  let cached = karaokeCache.get(line);
  if (cached) return cached;
  const tokens = line.text.split(/\s+/).filter(Boolean);
  const weights = tokens.map(tokenWeight);
  const total = weights.reduce((a, b) => a + b, 0);
  cached = {tokens, weights, total};
  karaokeCache.set(line, cached);
  return cached;
}

export function lyricKaraoke(
  lines: Lyric[],
  index: number,
  position: number,
  trackLength = 0,
): {spoken: string; upcoming: string} {
  const line = lines[index];
  if (!line || !line.text) return {spoken: '', upcoming: ''};
  if (line.words?.length) {
    const spoken: string[] = [];
    const upcoming: string[] = [];
    for (const w of line.words) {
      if (w.at <= position + 0.04) spoken.push(w.text);
      else upcoming.push(w.text);
    }
    if (!spoken.length && position >= line.at) spoken.push(upcoming.shift()!);
    return {spoken: spoken.join(' '), upcoming: upcoming.join(' ')};
  }
  const {tokens, weights, total} = karaokeTokens(line);
  if (tokens.length <= 1) return {spoken: line.text, upcoming: ''};
  const nextAt = lines[index + 1]?.at;
  const rawSpan =
    nextAt !== undefined && nextAt > line.at
      ? nextAt - line.at
      : trackLength > line.at
        ? Math.min(8, trackLength - line.at)
        : Math.max(2.2, tokens.length * 0.42);
  // Singers typically finish a phrase slightly before the next line enters.
  const span = Math.max(0.75, Math.min(10, rawSpan * 0.92));
  const progress = Math.max(0, Math.min(1, (position - line.at) / span));
  const threshold = progress * total;
  let acc = 0;
  let split = 1;
  for (let i = 0; i < tokens.length; i++) {
    acc += weights[i];
    if (acc - weights[i] * 0.55 <= threshold) split = i + 1;
  }
  return {
    spoken: tokens.slice(0, split).join(' '),
    upcoming: tokens.slice(split).join(' '),
  };
}
