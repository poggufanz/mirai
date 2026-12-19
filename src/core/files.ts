// Keep local URIs intact, including escaped spaces. Never touch the actual file.
export function mergeFiles(existing: string[], incoming: string[]) {
  const valid = incoming.filter(
    (s) => typeof s === 'string' && s.length <= 16384 && /^file:\/\/\//i.test(s) && !/[\r\n\0]/.test(s),
  );
  return [...new Set([...existing, ...valid])].slice(0, 32);
}

export function removeFile(files: string[], uri: string) {
  return files.filter((file) => file !== uri);
}

export const textLimit = 16384;
export function validText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= textLimit &&
    !!value.trim() &&
    !value.includes('\0') &&
    new TextEncoder().encode(value).length <= textLimit
  );
}

export function remember(previous: string[], text: string, limit: number) {
  if (!validText(text)) return previous;
  return [text, ...previous.filter((item) => item !== text)].slice(0, limit);
}

export function plainTextMime(types: string[]) {
  if (
    types.some((type) =>
      /password|secret|sensitive|x-kde-onlyreplace|x-keepass|concealed|confidential|x-gnome-copied-files|text\/uri-list/i.test(
        type,
      ),
    )
  )
    return;
  return (
    types.find((type) => /^text\/plain;\s*charset=utf-8$/i.test(type)) ??
    types.find((type) => type === 'UTF8_STRING' || type === 'text/plain')
  );
}

export function selectFiles(
  files: string[],
  selected: Set<string>,
  uri: string,
  anchor: string,
  range: boolean,
) {
  const start = files.indexOf(anchor),
    end = files.indexOf(uri);
  if (end === -1) return selected;
  const next = new Set(selected);
  if (range && start !== -1) {
    for (const file of files.slice(Math.min(start, end), Math.max(start, end) + 1)) next.add(file);
  } else if (next.has(uri)) next.delete(uri);
  else next.add(uri);
  return next;
}

export function sortHistory(items: string[], pinned: string[]) {
  const pinSet = new Set(pinned);
  return [...pinned.filter((item) => items.includes(item)), ...items.filter((item) => !pinSet.has(item))];
}

export function filterHistoryResult(
  items: string[],
  query: string,
): {items: string[]; invalidRegex: boolean} {
  const clean = query.trim();
  if (!clean) return {items, invalidRegex: false};
  if (clean.length <= 120 && clean.startsWith('/')) {
    const match = /^\/(.+)\/([gimsuy]*)$/.exec(clean);
    if (match) {
      try {
        const flags = match[2].includes('i') ? match[2] : match[2] + 'i';
        const re = new RegExp(match[1], flags.replace(/g/g, ''));
        return {items: items.filter((item) => re.test(item)), invalidRegex: false};
      } catch {
        const fallback = match[1].toLowerCase();
        return {
          items: items.filter((item) => item.toLowerCase().includes(fallback)),
          invalidRegex: true,
        };
      }
    }
  }
  const needle = clean.toLowerCase();
  return {items: items.filter((item) => item.toLowerCase().includes(needle)), invalidRegex: false};
}

export function filterHistory(items: string[], query: string) {
  return filterHistoryResult(items, query).items;
}

export type SurfaceTone = 'dark' | 'light' | 'sky-deep';
export type ShelfData = {files: string[]; texts: string[]};
export type ClipboardData = {
  history: string[];
  pinned?: string[];
  paused?: boolean;
  showHistory?: boolean;
  enabled: boolean;
  surface?: string;
  tone?: SurfaceTone;
};
export type TrayUpdate = Partial<ShelfData & ClipboardData>;
export type TrayMessage =
  | ShelfData
  | {copy: string}
  | {remove: string}
  | {pin: string}
  | {pause: boolean}
  | {view: 'shelf' | 'history'}
  | {clear: true}
  | {close: true};
