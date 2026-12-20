import ICAL from 'ical.js';
import type {CalendarEvent} from './agenda';

type Event = InstanceType<typeof ICAL.Event>;
type Time = InstanceType<typeof ICAL.Time>;

const dayMs = 86400000;
const formatCache = new Map<string, Intl.DateTimeFormat | null>();

function zoneFormatter(zone: string) {
  if (formatCache.has(zone)) return formatCache.get(zone)!;
  try {
    const fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hourCycle: 'h23',
    });
    formatCache.set(zone, fmt);
    return fmt;
  } catch {
    formatCache.set(zone, null);
    return null;
  }
}

function roughMs(time: Time) {
  return Date.UTC(
    time.year,
    time.month - 1,
    time.day,
    time.isDate ? 0 : time.hour,
    time.isDate ? 0 : time.minute,
    time.isDate ? 0 : time.second,
  );
}

// ICAL honours VTIMEZONE definitions. Some feeds only specify an IANA TZID.
function instant(time: Time, event: Event) {
  if (time.isDate) return new Date(time.year, time.month - 1, time.day).getTime();
  if (time.zone !== ICAL.Timezone.localTimezone) return time.toUnixTime() * 1000;
  const zone = event.component.getFirstProperty('dtstart')?.getParameter('tzid');
  if (typeof zone !== 'string') return time.toJSDate().getTime();
  const format = zoneFormatter(zone);
  if (!format) return time.toJSDate().getTime();
  const target = Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second);
  let at = target;
  for (let i = 0; i < 3; i++) {
    const parts: Record<string, number> = {};
    for (const {type, value} of format.formatToParts(new Date(at)))
      if (type !== 'literal') parts[type] = Number(value);
    const delta =
      target - Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    at += delta;
    if (!delta) break;
  }
  return at;
}

const plainWeekdays = new Set(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']);

function fastForwardStart(event: Event, from: number): Time | undefined {
  const rrule = event.component.getFirstPropertyValue('rrule') as
    | {
        freq?: string;
        interval?: number;
        count?: number | null;
        until?: Time | null;
        parts?: Record<string, unknown>;
      }
    | null
    | undefined;
  if (!rrule || rrule.count) return undefined;
  if (event.component.getFirstProperty('rdate')) return undefined;
  const parts = rrule.parts ?? {};
  const partKeys = Object.keys(parts);
  const freq = rrule.freq;
  const interval = Math.max(1, rrule.interval || 1);
  const startMs = roughMs(event.startDate);
  const targetMs = from - 32 * dayMs;
  if (startMs >= targetMs) return undefined;
  if (freq === 'DAILY' || freq === 'WEEKLY') {
    if (partKeys.length > 0) {
      if (partKeys.length !== 1 || partKeys[0] !== 'BYDAY') return undefined;
      const byday = parts.BYDAY;
      if (!Array.isArray(byday) || !byday.every((tok) => typeof tok === 'string' && plainWeekdays.has(tok)))
        return undefined;
    }
    const stepDays = interval * (freq === 'WEEKLY' ? 7 : 1);
    const steps = Math.floor((targetMs - startMs) / (stepDays * dayMs));
    if (steps <= 0) return undefined;
    const jumped = event.startDate.clone();
    jumped.adjust(steps * stepDays, 0, 0, 0);
    return jumped;
  }
  if (freq === 'MONTHLY' && partKeys.length === 0 && event.startDate.day <= 28) {
    const target = new Date(targetMs);
    const monthsDiff =
      (target.getUTCFullYear() - event.startDate.year) * 12 +
      (target.getUTCMonth() + 1 - event.startDate.month);
    const steps = Math.floor(monthsDiff / interval);
    if (steps <= 0) return undefined;
    const totalMonths = event.startDate.month - 1 + steps * interval;
    const jumped = event.startDate.clone();
    jumped.year += Math.floor(totalMonths / 12);
    jumped.month = (totalMonths % 12) + 1;
    return roughMs(jumped) < targetMs ? jumped : undefined;
  }
  if (
    freq === 'YEARLY' &&
    partKeys.length === 0 &&
    !(event.startDate.month === 2 && event.startDate.day === 29)
  ) {
    const target = new Date(targetMs);
    const yearsDiff = target.getUTCFullYear() - event.startDate.year;
    const steps = Math.floor(yearsDiff / interval);
    if (steps <= 0) return undefined;
    const jumped = event.startDate.clone();
    jumped.year += steps * interval;
    return roughMs(jumped) < targetMs ? jumped : undefined;
  }
  return undefined;
}

function isExpiredSeries(event: Event, from: number, hasExceptions: boolean) {
  if (hasExceptions || event.component.getFirstProperty('rdate')) return false;
  const rrule = event.component.getFirstPropertyValue('rrule') as {until?: Time | null} | null | undefined;
  if (!rrule?.until) return false;
  return roughMs(rrule.until) < from - 32 * dayMs;
}

const meetingHosts =
  /^https:\/\/(?:meet\.google\.com|(?:[a-z0-9-]+\.)?zoom\.us|teams\.(?:microsoft|live)\.com|(?:[a-z0-9-]+\.)?webex\.com|meet\.jit\.si|discord\.gg)\/[^\s<>()"]+$/i;

function extractMeetingLink(event: Event): string | undefined {
  for (const prop of ['x-google-conference', 'url', 'location', 'description']) {
    const raw = event.component.getFirstPropertyValue(prop);
    if (typeof raw !== 'string' || !raw) continue;
    const matches = raw.match(/https:\/\/[^\s<>()"']+/gi);
    if (!matches) continue;
    for (const candidate of matches) {
      const cleaned = candidate.replace(/[.,;!?]+$/, '');
      if (meetingHosts.test(cleaned)) return cleaned.slice(0, 512);
    }
  }
  return undefined;
}

export function parseCalendar(raw: string, from: number, until: number) {
  const component = new ICAL.Component(ICAL.parse(raw));
  if (component.name !== 'vcalendar') throw Error('Not a calendar');
  const results: CalendarEvent[] = [];
  const events = component.getAllSubcomponents('vevent').map((c) => new ICAL.Event(c, {exceptions: []}));
  const overrides = new Map<string, Event[]>();
  for (const event of events)
    if (event.isRecurrenceException()) {
      const group = overrides.get(event.uid) ?? [];
      group.push(event);
      overrides.set(event.uid, group);
    }
  const linkCache = new WeakMap<Event, string | undefined>();
  const meetingLink = (event: Event) => {
    if (linkCache.has(event)) return linkCache.get(event);
    const link = extractMeetingLink(event);
    linkCache.set(event, link);
    return link;
  };
  const cancelled = (e: Event) => e.component.getFirstPropertyValue('status') === 'CANCELLED';
  const add = (event: Event, startDate: Time, endDate: Time) => {
    if (cancelled(event)) return false;
    const start = instant(startDate, event);
    const end = Math.max(start, instant(endDate, event));
    if (Number.isFinite(start) && Number.isFinite(end) && end >= from && start < until) {
      const link = meetingLink(event);
      results.push({
        title: (event.summary || 'Calendar event').slice(0, 320),
        start,
        end,
        allDay: startDate.isDate,
        ...(link ? {link} : {}),
      });
      return true;
    }
    return false;
  };
  const maxTotalResults = 4000;
  const maxPerEventResults = 250;
  const maxPerEventIterations = 3000;
  for (const event of events) {
    if (results.length >= maxTotalResults) break;
    try {
      if (event.isRecurrenceException() || cancelled(event) || !event.startDate) continue;
      if (!event.isRecurring()) {
        // Pre-filter out-of-window events before timezone formatting.
        const rStart = roughMs(event.startDate);
        const rEnd = Math.max(rStart, event.endDate ? roughMs(event.endDate) : rStart);
        if (rEnd < from - 2 * dayMs || rStart > until + 2 * dayMs) continue;
        add(event, event.startDate, event.endDate);
        continue;
      }
      const exList = overrides.get(event.uid) ?? [];
      if (isExpiredSeries(event, from, exList.length > 0)) continue;
      for (const other of exList) event.relateException(other);
      const jumped = fastForwardStart(event, from);
      const iterator = jumped ? event.iterator(jumped) : event.iterator();
      let perEvent = 0;
      for (
        let i = 0;
        i < maxPerEventIterations && perEvent < maxPerEventResults && results.length < maxTotalResults;
        i++
      ) {
        const next = iterator.next();
        if (!next || next.toUnixTime() * 1000 > until + dayMs) break;
        if (next.toUnixTime() * 1000 < from - 32 * dayMs) continue;
        const {item, startDate, endDate} = event.getOccurrenceDetails(next);
        if (add(item, startDate, endDate)) perEvent++;
      }
    } catch {
      // A damaged record must not suppress the rest of the user's calendar.
    }
  }
  return results.sort((a, b) => a.start - b.start);
}
