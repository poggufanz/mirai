export type Weather = {
  degrees: number;
  low: number;
  high: number;
  description: string;
  icon: string;
  time: number;
};

export type WeatherUnit = 'auto' | 'c' | 'f';
export type HourlyPoint = {time: number; degrees: number; icon: string};
export type DailyPoint = {day: string; low: number; high: number; icon: string};

const fahrenheitRegions = new Set(['US', 'BS', 'BZ', 'KY', 'PW']);

export function resolveWeatherUnit(unit: string, locale?: string): 'c' | 'f' {
  if (unit === 'f') return 'f';
  if (unit === 'c') return 'c';
  const loc = locale ?? Intl.DateTimeFormat().resolvedOptions().locale ?? '';
  const region = /-([A-Z]{2})\b/i.exec(loc)?.[1]?.toUpperCase();
  return region && fahrenheitRegions.has(region) ? 'f' : 'c';
}

export function formatTemp(celsius: number, unit: string, locale?: string): string {
  const target = resolveWeatherUnit(unit, locale);
  const val = target === 'f' ? Math.round((celsius * 9) / 5 + 32) : Math.round(celsius);
  return val + (target === 'f' ? '°F' : '°C');
}

function symbolMeta(code: string): [string, string] {
  const night = code.endsWith('_night');
  const sky = code.split('_')[0];
  if (sky.includes('thunder')) return ['Thunderstorms', 'storm'];
  if (sky.includes('sleet') || sky.includes('snow')) return ['Snow or sleet', 'snow'];
  if (sky.includes('rain')) return ['Rain showers', 'showers'];
  if (sky === 'fog') return ['Fog', 'fog'];
  if (sky === 'cloudy') return ['Overcast', 'overcast'];
  if (sky === 'partlycloudy' || sky === 'fair') return ['Partly cloudy', night ? 'few-clouds-night' : 'few-clouds'];
  return [sky === 'clearsky' ? 'Clear sky' : 'Local forecast', night ? 'clear-night' : 'clear'];
}

export function forecast(json: unknown, now = Date.now()): Weather | undefined {
  type Sample = {
    time?: string;
    data?: {
      instant?: {details?: {air_temperature?: number}};
      next_1_hours?: {summary?: {symbol_code?: string}};
      next_6_hours?: {summary?: {symbol_code?: string}};
    };
  };
  const list = (json as {properties?: {timeseries?: Sample[]}})?.properties?.timeseries;
  if (!Array.isArray(list)) return;
  const valid = list.filter((sample) => {
    const time = Date.parse(sample?.time ?? '');
    return (
      time >= now - 3600000 &&
      time < now + 86400000 &&
      Number.isFinite(sample?.data?.instant?.details?.air_temperature)
    );
  });
  if (!valid.length) return;
  const temperatures = valid.map((item) => Math.round(item.data!.instant!.details!.air_temperature!));
  const data = valid[0].data!;
  const code = data.next_1_hours?.summary?.symbol_code ?? data.next_6_hours?.summary?.symbol_code ?? '';
  const [description, icon] = symbolMeta(code);
  return {
    degrees: temperatures[0],
    low: Math.min(...temperatures),
    high: Math.max(...temperatures),
    description,
    icon: 'weather-' + icon + '-symbolic',
    time: now,
  };
}

export function extendedForecast(
  json: unknown,
  now = Date.now(),
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): {hourly: HourlyPoint[]; daily: DailyPoint[]} {
  type Sample = {
    time?: string;
    data?: {
      instant?: {details?: {air_temperature?: number}};
      next_1_hours?: {summary?: {symbol_code?: string}};
      next_6_hours?: {summary?: {symbol_code?: string}};
    };
  };
  const list = (json as {properties?: {timeseries?: Sample[]}})?.properties?.timeseries;
  if (!Array.isArray(list)) return {hourly: [], daily: []};
  const valid = list
    .map((sample) => ({
      time: Date.parse(sample?.time ?? ''),
      temp: sample?.data?.instant?.details?.air_temperature,
      code:
        sample?.data?.next_1_hours?.summary?.symbol_code ??
        sample?.data?.next_6_hours?.summary?.symbol_code ??
        '',
    }))
    .filter((s): s is {time: number; temp: number; code: string} => Number.isFinite(s.time) && Number.isFinite(s.temp));
  const hourly: HourlyPoint[] = [];
  for (const offsetHours of [3, 6, 9, 12]) {
    const target = now + offsetHours * 3600000;
    const match = valid.find((s) => s.time >= target - 1800000 && s.time <= target + 5400000);
    if (match) {
      hourly.push({
        time: match.time,
        degrees: Math.round(match.temp),
        icon: 'weather-' + symbolMeta(match.code)[1] + '-symbolic',
      });
    }
  }
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat(undefined, {timeZone: zone, weekday: 'short'});
  } catch {
    fmt = new Intl.DateTimeFormat(undefined, {weekday: 'short'});
  }
  let dayKeyFmt: Intl.DateTimeFormat;
  try {
    dayKeyFmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    dayKeyFmt = new Intl.DateTimeFormat('en-CA', {year: 'numeric', month: '2-digit', day: '2-digit'});
  }
  const buckets = new Map<string, {day: string; temps: number[]; icon: string}>();
  for (const s of valid) {
    if (s.time < now - 3600000) continue;
    const key = dayKeyFmt.format(new Date(s.time));
    const bucket = buckets.get(key) ?? {
      day: fmt.format(new Date(s.time)),
      temps: [],
      icon: 'weather-' + symbolMeta(s.code)[1] + '-symbolic',
    };
    bucket.temps.push(Math.round(s.temp));
    if (s.code && !s.code.endsWith('_night')) bucket.icon = 'weather-' + symbolMeta(s.code)[1] + '-symbolic';
    buckets.set(key, bucket);
  }
  const daily: DailyPoint[] = [...buckets.values()].slice(0, 5).map((b) => ({
    day: b.day,
    low: Math.min(...b.temps),
    high: Math.max(...b.temps),
    icon: b.icon,
  }));
  return {hourly, daily};
}
