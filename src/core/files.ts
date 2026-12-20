// Keep local URIs intact, including escaped spaces. Never touch the actual file.
export function mergeFilesReport(
  existing: string[],
  incoming: string[],
): {files: string[]; added: number; skipped: number} {
  const valid = incoming.filter(
    (s) => typeof s === 'string' && s.length <= 16384 && /^file:\/\/\//i.test(s) && !/[\r\n\0]/.test(s),
  );
  const existingSet = new Set(existing);
  const uniqueNew = [...new Set(valid)].filter((s) => !existingSet.has(s));
  const room = Math.max(0, 32 - existing.length);
  const accepted = uniqueNew.slice(0, room);
  return {
    files: [...existing, ...accepted],
    added: accepted.length,
    skipped: uniqueNew.length - accepted.length,
  };
}

export function mergeFiles(existing: string[], incoming: string[]) {
  return mergeFilesReport(existing, incoming).files;
}

export function removeFile(files: string[], uri: string) {
  return files.filter((file) => file !== uri);
}

export const textLimit = 16384;
export const imageLimit = 4 * 1024 * 1024;
export const imagePrefix = 'mirai-img:';
export type ClipboardImage = {
  token: string;
  path: string;
  mime: string;
  bytes: number;
  label: string;
  created: number;
};

export function isImageToken(value: string): boolean {
  return value.startsWith(imagePrefix) && /^mirai-img:[a-f0-9]{16}\.(?:png|jpg|webp)$/.test(value);
}

export function validText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= textLimit &&
    !!value.trim() &&
    !value.includes('\0') &&
    new TextEncoder().encode(value).length <= textLimit
  );
}

export function validHistoryEntry(value: unknown): value is string {
  return typeof value === 'string' && (isImageToken(value) || validText(value));
}

export function remember(previous: string[], text: string, limit: number) {
  if (!validHistoryEntry(text)) return previous;
  return [text, ...previous.filter((item) => item !== text)].slice(0, limit);
}

const sensitiveMime =
  /password|secret|sensitive|x-kde-onlyreplace|x-keepass|concealed|confidential|x-gnome-copied-files|text\/uri-list/i;

export function plainTextMime(types: string[]) {
  if (types.some((type) => sensitiveMime.test(type))) return;
  return (
    types.find((type) => /^text\/plain;\s*charset=utf-8$/i.test(type)) ??
    types.find((type) => type === 'UTF8_STRING' || type === 'text/plain')
  );
}

export function imageMime(types: string[]): string | undefined {
  if (types.some((type) => sensitiveMime.test(type))) return;
  for (const preferred of ['image/png', 'image/jpeg', 'image/webp']) {
    if (types.includes(preferred)) return preferred;
  }
  return undefined;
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
  images?: Record<string, ClipboardImage>,
): {items: string[]; invalidRegex: boolean} {
  const clean = query.trim();
  if (!clean) return {items, invalidRegex: false};
  const labelFor = (item: string) => (isImageToken(item) ? (images?.[item]?.label ?? 'Image') : item);
  if (clean.length <= 120 && clean.startsWith('/')) {
    const match = /^\/(.+)\/([gimsuy]*)$/.exec(clean);
    if (match) {
      try {
        const flags = match[2].includes('i') ? match[2] : match[2] + 'i';
        const re = new RegExp(match[1], flags.replace(/g/g, ''));
        return {items: items.filter((item) => re.test(labelFor(item))), invalidRegex: false};
      } catch {
        const fallback = match[1].toLowerCase();
        return {
          items: items.filter((item) => labelFor(item).toLowerCase().includes(fallback)),
          invalidRegex: true,
        };
      }
    }
  }
  const needle = clean.toLowerCase();
  return {items: items.filter((item) => labelFor(item).toLowerCase().includes(needle)), invalidRegex: false};
}

export function filterHistory(items: string[], query: string, images?: Record<string, ClipboardImage>) {
  return filterHistoryResult(items, query, images).items;
}

export type SurfaceTone = 'dark' | 'light' | 'sky-deep';
export type ShelfData = {files: string[]; texts: string[]; autoRemove?: boolean};
export type ClipboardData = {
  history: string[];
  pinned?: string[];
  images?: Record<string, ClipboardImage>;
  paused?: boolean;
  canUndoClipboard?: boolean;
  showHistory?: boolean;
  enabled: boolean;
  surface?: string;
  tone?: SurfaceTone;
};
export type TrayUpdate = Partial<ShelfData & ClipboardData>;
export type TrayMessage =
  | {files: string[]; texts: string[]}
  | {copy: string; closeAfter?: boolean}
  | {copyImage: string; closeAfter?: boolean}
  | {remove: string}
  | {pin: string}
  | {pause: boolean}
  | {autoRemove: boolean}
  | {undoClipboard: true}
  | {view: 'shelf' | 'history'}
  | {clear: true}
  | {close: true};
