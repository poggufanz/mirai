export type Weather = {
  degrees: number;
  low: number;
  high: number;
  description: string;
  icon: string;
  time: number;
};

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
  const night = code.endsWith('_night');
  const sky = code.split('_')[0];
  const [description, icon] = sky.includes('thunder')
    ? ['Thunderstorms', 'storm']
    : sky.includes('sleet') || sky.includes('snow')
      ? ['Snow or sleet', 'snow']
      : sky.includes('rain')
        ? ['Rain showers', 'showers']
        : sky === 'fog'
          ? ['Fog', 'fog']
          : sky === 'cloudy'
            ? ['Overcast', 'overcast']
            : sky === 'partlycloudy' || sky === 'fair'
              ? ['Partly cloudy', night ? 'few-clouds-night' : 'few-clouds']
              : [sky === 'clearsky' ? 'Clear sky' : 'Local forecast', night ? 'clear-night' : 'clear'];
  return {
    degrees: temperatures[0],
    low: Math.min(...temperatures),
    high: Math.max(...temperatures),
    description,
    icon: 'weather-' + icon + '-symbolic',
    time: now,
  };
}
