export type Lyric = {at: number; text: string};
export function parseLyrics(raw: string): Lyric[] {
  const result: Lyric[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const matches = [...line.matchAll(/\[(\d+):([0-5]\d(?:[.:]\d+)?)\]/g)];
    const text = line
      .replace(/\[[\d.:]+\]/g, '')
      .trim()
      .slice(0, 500);
    for (const m of matches) result.push({at: Number(m[1]) * 60 + Number(m[2].replace(':', '.')), text});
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
