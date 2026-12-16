import ICAL from 'ical.js';
import type {CalendarEvent} from './agenda';

type Event = InstanceType<typeof ICAL.Event>;
type Time = InstanceType<typeof ICAL.Time>;

// ICAL honours VTIMEZONE definitions. Some feeds only specify an IANA TZID.
function instant(time: Time, event: Event) {
  if (time.isDate) return new Date(time.year, time.month - 1, time.day).getTime();
  if (time.zone !== ICAL.Timezone.localTimezone) return time.toUnixTime() * 1000;
  const zone = event.component.getFirstProperty('dtstart')?.getParameter('tzid');
  if (typeof zone !== 'string') return time.toJSDate().getTime();
  try {
    const format = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hourCycle: 'h23',
    });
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
  } catch {
    return time.toJSDate().getTime();
  }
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
  const cancelled = (e: Event) => e.component.getFirstPropertyValue('status') === 'CANCELLED';
  const add = (event: Event, startDate: Time, endDate: Time) => {
    if (cancelled(event)) return;
    const start = instant(startDate, event);
    const end = Math.max(start, instant(endDate, event));
    if (Number.isFinite(start) && Number.isFinite(end) && end >= from && start < until)
      results.push({
        title: (event.summary || 'Calendar event').slice(0, 320),
        start,
        end,
        allDay: startDate.isDate,
      });
  };
  let limit = 60000;
  for (const event of events) {
    if (results.length >= 2000 || limit <= 0) break;
    try {
      if (event.isRecurrenceException() || cancelled(event) || !event.startDate) continue;
      if (!event.isRecurring()) {
        add(event, event.startDate, event.endDate);
        continue;
      }
      for (const other of overrides.get(event.uid) ?? []) event.relateException(other);
      const iterator = event.iterator();
      for (let i = 0; i < 16000 && --limit > 0 && results.length < 2000; i++) {
        const next = iterator.next();
        if (!next || next.toUnixTime() * 1000 > until + 86400000) break;
        if (next.toUnixTime() * 1000 < from - 32 * 86400000) continue;
        const {item, startDate, endDate} = event.getOccurrenceDetails(next);
        add(item, startDate, endDate);
      }
    } catch {
      // A damaged record must not suppress the rest of the user's calendar.
    }
  }
  return results.sort((a, b) => a.start - b.start);
}
