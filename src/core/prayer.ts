import {CalculationMethod, Coordinates, Madhab, PolarCircleResolution, PrayerTimes, Qibla} from 'adhan';
import {shift, pad} from './agenda';

export type Place = {name: string; lat: number; lon: number; zone: string};
export const cities: Place[] = [
  {name: 'Jakarta', lat: -6.21, lon: 106.85, zone: 'Asia/Jakarta'},
  {name: 'Bandung', lat: -6.92, lon: 107.62, zone: 'Asia/Jakarta'},
  {name: 'Surabaya', lat: -7.25, lon: 112.75, zone: 'Asia/Jakarta'},
  {name: 'Semarang', lat: -6.99, lon: 110.42, zone: 'Asia/Jakarta'},
  {name: 'Yogyakarta', lat: -7.8, lon: 110.37, zone: 'Asia/Jakarta'},
  {name: 'Medan', lat: 3.59, lon: 98.67, zone: 'Asia/Jakarta'},
  {name: 'Makassar', lat: -5.15, lon: 119.43, zone: 'Asia/Makassar'},
  {name: 'Denpasar', lat: -8.65, lon: 115.22, zone: 'Asia/Makassar'},
  {name: 'Jayapura', lat: -2.53, lon: 140.72, zone: 'Asia/Jayapura'},
  {name: 'Kuala Lumpur', lat: 3.14, lon: 101.69, zone: 'Asia/Kuala_Lumpur'},
  {name: 'Singapore', lat: 1.29, lon: 103.85, zone: 'Asia/Singapore'},
  {name: 'Mecca', lat: 21.42, lon: 39.83, zone: 'Asia/Riyadh'},
  {name: 'Cairo', lat: 30.04, lon: 31.24, zone: 'Africa/Cairo'},
  {name: 'London', lat: 51.51, lon: -0.13, zone: 'Europe/London'},
  {name: 'New York', lat: 40.71, lon: -74.01, zone: 'America/New_York'},
  {name: 'Tokyo', lat: 35.68, lon: 139.69, zone: 'Asia/Tokyo'},
];

export const methods = ['auto', ...Object.keys(CalculationMethod).filter((name) => name !== 'Other')];

export function methodFor(zone: string) {
  switch (zone) {
    case 'Asia/Jakarta':
    case 'Asia/Pontianak':
    case 'Asia/Makassar':
    case 'Asia/Jayapura':
    case 'Asia/Kuala_Lumpur':
    case 'Asia/Singapore':
    case 'Asia/Kuching':
    case 'Asia/Brunei':
      return 'Singapore';
    case 'Asia/Riyadh':
      return 'UmmAlQura';
    case 'Africa/Cairo':
      return 'Egyptian';
    case 'Asia/Dubai':
      return 'Dubai';
    case 'Asia/Kuwait':
      return 'Kuwait';
    case 'Asia/Qatar':
      return 'Qatar';
    case 'Asia/Tehran':
      return 'Tehran';
    case 'Asia/Karachi':
    case 'Asia/Dhaka':
    case 'Asia/Kolkata':
      return 'Karachi';
    case 'Europe/Istanbul':
      return 'Turkey';
    default:
      return zone.startsWith('America/') ? 'NorthAmerica' : 'MuslimWorldLeague';
  }
}

const zoneFormatters = new Map<string, Intl.DateTimeFormat | null>();

function formatterFor(zone: string) {
  if (!zone.trim()) return null;
  if (zoneFormatters.has(zone)) return zoneFormatters.get(zone)!;
  let fmt: Intl.DateTimeFormat | null;
  try {
    fmt = new Intl.DateTimeFormat('en-GB', {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
      timeZone: zone,
    });
  } catch {
    fmt = null;
  }
  if (zoneFormatters.size >= 64) {
    const oldest = zoneFormatters.keys().next().value;
    if (oldest !== undefined) zoneFormatters.delete(oldest);
  }
  zoneFormatters.set(zone, fmt);
  return fmt;
}

export function validZone(zone: string) {
  return formatterFor(zone) !== null;
}

export function localParts(now: Date, zone: string) {
  const format = formatterFor(zone);
  if (!format) throw new RangeError('Invalid time zone: ' + zone);
  const result: Record<string, number> = {};
  for (const {type, value} of format.formatToParts(now)) if (type !== 'literal') result[type] = Number(value);
  return result;
}

export function zoneTime(date: Date, zone: string) {
  if (!Number.isFinite(date.getTime())) return '—';
  const p = localParts(date, zone);
  return pad(p.hour) + ':' + pad(p.minute);
}

export function worldClock(now: Date, zone: string) {
  if (!validZone(zone)) return 'Invalid time zone';
  const p = localParts(now, zone);
  const offset =
    (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) -
      Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes())) /
    3600000;
  return (
    zone.split('/').pop()!.replaceAll('_', ' ') +
    '  ' +
    zoneTime(now, zone) +
    '  ' +
    (offset > 0 ? '+' : '') +
    offset +
    ' h'
  );
}

export function schedule(now: Date, place: Place, requested: string, hanafi: boolean) {
  const coords = new Coordinates(place.lat, place.lon);
  const method =
    requested !== 'auto' && methods.includes(requested)
      ? (requested as keyof typeof CalculationMethod)
      : methodFor(place.zone);
  const params = CalculationMethod[method]();
  params.madhab = hanafi ? Madhab.Hanafi : Madhab.Shafi;
  params.polarCircleResolution = PolarCircleResolution.AqrabYaum;
  const {year, month, day} = localParts(now, place.zone);
  const localDay = new Date(year, month - 1, day, 12);
  const prayers = (date: Date) => {
    const t = new PrayerTimes(coords, date, params);
    return [
      {name: 'Fajr', at: t.fajr},
      {name: 'Sunrise', at: t.sunrise},
      {name: 'Dhuhr', at: t.dhuhr},
      {name: 'Asr', at: t.asr},
      {name: 'Maghrib', at: t.maghrib},
      {name: 'Isha', at: t.isha},
    ];
  };
  const today = prayers(localDay);
  const times = [...today, prayers(shift(localDay, 1))[0]].filter(
    (p) => p.name !== 'Sunrise' && Number.isFinite(+p.at),
  );
  return {
    today,
    times,
    next: times.find((p) => p.at > now),
    method,
    direction: Math.round(Qibla(coords)) % 360,
    progress: (+now - +today[1].at) / (+today[4].at - +today[1].at),
  };
}
