import {normalizeCalendarUrl} from './url';

export const pad = (n: number) => String(n).padStart(2, '0');
export const clock = (d: Date) => pad(d.getHours()) + ':' + pad(d.getMinutes());
export const day = (d: Date) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());

export function shift(date: Date, count: number) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + count, 12);
}

export function parseDate(value: string) {
  const match = /^(\d{4})-(\d\d)-(\d\d)$/.exec(value);
  if (!match) return;
  const parsed = new Date(+match[1], +match[2] - 1, +match[3], 12);
  return day(parsed) === value ? parsed : undefined;
}

export function withTime(date: string, value: string) {
  const parsed = parseDate(date);
  if (!parsed || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return;
  parsed.setHours(+value.slice(0, 2), +value.slice(3), 0, 0);
  return clock(parsed) === value ? parsed.getTime() : undefined;
}

export function calendarDays(date: Date, month: boolean) {
  const start = month ? new Date(date.getFullYear(), date.getMonth(), 1) : date;
  const monday = shift(start, -((start.getDay() + 6) % 7));
  // Show only weeks that intersect the selected month, including February
  // with four complete weeks and months spanning six calendar rows.
  const length = month
    ? Math.ceil(daysBetween(monday, new Date(date.getFullYear(), date.getMonth() + 1, 1)) / 7) * 7
    : 7;
  return Array.from({length}, (_, i) => shift(monday, i));
}

export function daysBetween(now: Date, target: Date) {
  const ordinal = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((ordinal(target) - ordinal(now)) / 86400000);
}

export const colors = ['#9bbaff', '#89e2c6', '#ffbd91', '#d2abff', '#ffa3bb'];

export type TaskRepeat = 'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly';
export const taskRepeats: readonly TaskRepeat[] = ['none', 'daily', 'weekdays', 'weekly', 'monthly'];

export type Task = {
  id: string;
  date: string;
  title: string;
  start: string;
  end: string;
  color: number;
  done: boolean;
  snooze?: number;
  repeat?: TaskRepeat;
};

export function nextRecurrenceDate(dateStr: string, repeat?: TaskRepeat): string | undefined {
  if (!repeat || repeat === 'none') return undefined;
  const parsed = parseDate(dateStr);
  if (!parsed) return undefined;
  if (repeat === 'daily') return day(shift(parsed, 1));
  if (repeat === 'weekly') return day(shift(parsed, 7));
  if (repeat === 'weekdays') {
    let next = shift(parsed, 1);
    while (next.getDay() === 0 || next.getDay() === 6) next = shift(next, 1);
    return day(next);
  }
  const targetYear = parsed.getFullYear() + (parsed.getMonth() === 11 ? 1 : 0);
  const targetMonth = (parsed.getMonth() + 1) % 12;
  const maxDay = new Date(targetYear, targetMonth + 1, 0).getDate();
  return day(new Date(targetYear, targetMonth, Math.min(parsed.getDate(), maxDay), 12));
}

export function overdueTasks(tasks: Task[], todayKey: string): Task[] {
  return tasks
    .filter((t) => !t.done && t.date < todayKey)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.start || '24:00').localeCompare(b.start || '24:00'));
}

export type CalendarEvent = {
  title: string;
  start: number;
  end: number;
  allDay: boolean;
  link?: string;
  color?: number;
  calendar?: string;
};

export type CalendarFeed = {
  id: string;
  name: string;
  url: string;
  color: number;
  enabled: boolean;
};

export function decodeCalendarFeeds(raw: string | null): CalendarFeed[] {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return [];
  const legacyUrl = normalizeCalendarUrl(trimmed);
  if (legacyUrl) return [{id: 'default', name: 'Calendar', url: legacyUrl, color: 0, enabled: true}];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: CalendarFeed[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Partial<CalendarFeed>;
      const url = typeof entry.url === 'string' ? normalizeCalendarUrl(entry.url) : null;
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const id =
        typeof entry.id === 'string' && entry.id.trim() && entry.id.length <= 64
          ? entry.id.trim()
          : 'cal-' + (out.length + 1);
      const name =
        typeof entry.name === 'string' && entry.name.trim()
          ? entry.name.trim().slice(0, 64)
          : 'Calendar ' + (out.length + 1);
      const color =
        typeof entry.color === 'number' && Number.isInteger(entry.color)
          ? Math.max(0, Math.min(4, entry.color))
          : out.length % 5;
      out.push({id, name, url, color, enabled: entry.enabled !== false});
      if (out.length >= 8) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function encodeCalendarFeeds(feeds: CalendarFeed[]): string {
  return JSON.stringify(feeds.slice(0, 8));
}

export function taskError(item: Task) {
  if (!item.title.trim()) return 'Enter a task title.';
  if (!parseDate(item.date)) return 'Use a valid date in YYYY-MM-DD format.';
  if (
    (item.start && withTime(item.date, item.start) === undefined) ||
    (item.end && withTime(item.date, item.end) === undefined)
  )
    return 'Use 24-hour times such as 09:30.';
  if (item.end && (!item.start || item.end <= item.start)) return 'End time must follow the start time.';
  return '';
}

export function decodeTasks(value: string): Task[] {
  try {
    const data: unknown = JSON.parse(value);
    if (!Array.isArray(data)) return [];
    return data.filter(
      (item): item is Task =>
        item &&
        ['id', 'date', 'title', 'start', 'end'].every((k) => typeof item[k] === 'string') &&
        typeof item.done === 'boolean' &&
        Number.isInteger(item.color) &&
        colors[item.color] &&
        (item.snooze === undefined || Number.isFinite(item.snooze)) &&
        (item.repeat === undefined || taskRepeats.includes(item.repeat)) &&
        !taskError(item),
    );
  } catch {
    return [];
  }
}

export function onDay(event: CalendarEvent, date: Date) {
  const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const start = midnight.getTime();
  return (
    Math.max(event.end, event.start + 1) > start && event.start < midnight.setDate(midnight.getDate() + 1)
  );
}

export function indexEventsByDay(events: CalendarEvent[]): Map<string, CalendarEvent[]> {
  const map = new Map<string, CalendarEvent[]>();
  for (const e of events) {
    if (!Number.isFinite(e.start) || !Number.isFinite(e.end)) continue;
    const evEnd = Math.max(e.end, e.start + 1);
    const cur = new Date(e.start);
    cur.setHours(12, 0, 0, 0);
    for (let i = 0; i < 366; i++) {
      if (onDay(e, cur)) {
        const key = day(cur);
        const bucket = map.get(key);
        if (bucket) bucket.push(e);
        else map.set(key, [e]);
      }
      cur.setDate(cur.getDate() + 1);
      if (cur.getTime() - 43200000 >= evEnd) break;
    }
  }
  return map;
}

export function sortedTasks(tasks: Task[], date: string, manual: boolean) {
  const items = tasks.filter((task) => task.date === date);
  if (!manual) items.sort((a, b) => (a.start || '24:00').localeCompare(b.start || '24:00'));
  return items;
}

export function reorder<T>(items: T[], from: number, to: number) {
  if (from < 0 || from >= items.length || to < 0 || to >= items.length) return items;
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

export function reminders(task: Task) {
  if (task.done) return [];
  const alarms = [
    {time: withTime(task.date, task.start), label: 'Starting now'},
    {time: withTime(task.date, task.end), label: 'Time’s up'},
  ].filter((alarm): alarm is {time: number; label: string} => alarm.time !== undefined);
  if (task.snooze === undefined) return alarms;
  const snooze = task.snooze;
  // Snoozing the start notification must not discard a later end alarm.
  return [{time: snooze, label: 'Snoozed task'}, ...alarms.filter((a) => a.time > snooze)];
}

export type Daily = {water: number; sessions: number; minutes: number};
export type QuickNote = {
  id: string;
  text: string;
  updated: number;
  title?: string;
  pinned?: boolean;
};

export function decodeNotes(raw: string): QuickNote[] {
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    return data
      .filter(
        (item): item is QuickNote =>
          !!item &&
          typeof item.id === 'string' &&
          item.id.length > 0 &&
          item.id.length <= 64 &&
          typeof item.text === 'string' &&
          item.text.length <= 3000 &&
          typeof item.updated === 'number' &&
          Number.isFinite(item.updated) &&
          (item.title === undefined || (typeof item.title === 'string' && item.title.length <= 120)) &&
          (item.pinned === undefined || typeof item.pinned === 'boolean'),
      )
      .slice(0, 50);
  } catch {
    return [];
  }
}

export type NoteLine = {
  kind: 'heading' | 'check' | 'bullet' | 'text';
  text: string;
  checked?: boolean;
  lineIndex: number;
};

export function parseNoteLines(raw: string): NoteLine[] {
  return raw.split('\n').map((line, lineIndex) => {
    const check = /^\s*[-*]\s+\[([ xX])\]\s*(.*)$/.exec(line);
    if (check) return {kind: 'check', checked: check[1].toLowerCase() === 'x', text: check[2], lineIndex};
    const heading = /^\s*#{1,3}\s+(.+)$/.exec(line);
    if (heading) return {kind: 'heading', text: heading[1].trim(), lineIndex};
    const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
    if (bullet) return {kind: 'bullet', text: bullet[1], lineIndex};
    return {kind: 'text', text: line, lineIndex};
  });
}

export function toggleChecklistLine(raw: string, lineIndex: number): string {
  const lines = raw.split('\n');
  if (lineIndex < 0 || lineIndex >= lines.length) return raw;
  const line = lines[lineIndex];
  if (/^\s*[-*]\s+\[ \]/.test(line)) lines[lineIndex] = line.replace(/\[ \]/, '[x]');
  else if (/^\s*[-*]\s+\[[xX]\]/.test(line)) lines[lineIndex] = line.replace(/\[[xX]\]/, '[ ]');
  return lines.join('\n');
}

export function filterNotes(notes: QuickNote[], query: string): {index: number; note: QuickNote}[] {
  const needle = query.trim().toLowerCase();
  const entries = notes
    .map((note, index) => ({index, note}))
    .filter(({note}) => {
      if (!needle) return true;
      return (
        (note.title ?? '').toLowerCase().includes(needle) || note.text.toLowerCase().includes(needle)
      );
    });
  entries.sort((a, b) => Number(!!b.note.pinned) - Number(!!a.note.pinned) || b.note.updated - a.note.updated);
  return entries;
}

export function activeMeeting(
  events: CalendarEvent[],
  nowMs: number,
  leadMinutes: number,
): {event: CalendarEvent; live: boolean; minutesLeft: number} | undefined {
  const leadMs = Math.max(0, leadMinutes) * 60000;
  const candidates = events.filter(
    (e) => !e.allDay && e.end > nowMs && e.start <= nowMs + leadMs,
  );
  if (!candidates.length) return undefined;
  candidates.sort((a, b) => {
    const linkDiff = Number(!!b.link) - Number(!!a.link);
    if (linkDiff) return linkDiff;
    const liveA = a.start <= nowMs ? 1 : 0;
    const liveB = b.start <= nowMs ? 1 : 0;
    if (liveA !== liveB) return liveB - liveA;
    return a.start - b.start;
  });
  const event = candidates[0];
  const live = event.start <= nowMs;
  const minutesLeft = Math.max(0, Math.ceil(((live ? event.end : event.start) - nowMs) / 60000));
  return {event, live, minutesLeft};
}
export function weeklyMinutes(log: Record<string, Daily>, now: Date) {
  let total = 0;
  for (let i = 0; i < 7; i++) {
    total += log[day(shift(now, -i))]?.minutes ?? 0;
  }
  return total;
}
export function dailyLog(raw: string): Record<string, Daily> {
  const log: Record<string, Daily> = {};
  try {
    for (const [key, record] of Object.entries(JSON.parse(raw) as Record<string, Daily>)) {
      if (
        parseDate(key) &&
        record &&
        [record.water, record.sessions, record.minutes].every((x) => Number.isInteger(x) && x >= 0)
      )
        log[key] = record;
    }
  } catch {
    return {};
  }
  return log;
}
export function updateLog(log: Record<string, Daily>, date: Date, water: number, focus: number) {
  const key = day(date);
  const entry = log[key] ?? {water: 0, sessions: 0, minutes: 0};
  const next = {
    ...log,
    [key]: {
      water: Math.max(0, entry.water + water),
      minutes: entry.minutes + focus,
      sessions: entry.sessions + (focus > 0 ? 1 : 0),
    },
  };
  for (const expired of Object.keys(next).sort().slice(0, -180)) delete next[expired];
  return next;
}

export function moon(now: Date) {
  const period = 29.530588853;
  const age = ((((now.getTime() - Date.UTC(2000, 0, 6, 18, 14)) / 86400000 / period) % 1) + 1) % 1;
  return {
    phase: [
      'New moon',
      'Waxing crescent',
      'First quarter',
      'Waxing gibbous',
      'Full moon',
      'Waning gibbous',
      'Last quarter',
      'Waning crescent',
    ][Math.round(age * 8) % 8],
    light: Math.round(50 * (1 - Math.cos(age * 2 * Math.PI))),
    fullIn: Math.round(((1.5 - age) % 1) * period),
    age,
  };
}
