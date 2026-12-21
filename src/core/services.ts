import {decodeCalendarFeeds, type CalendarEvent} from './agenda';
import {Lifetime} from './lifetime';
import {lyricIndex, parseLyrics, type Lyric} from './lyrics';
import type {Media} from './mpris';
import {widgetPair} from './pages';
import type {Planner} from './planner';
import {checkRelease, transform} from './process';
import {extendedForecast, forecast, type DailyPoint, type HourlyPoint, type Weather} from './weather';
import {Web, WebError, type HttpCache} from './web';

const halfHour = 1800000;
const backoff = [15000, 45000, 120000, 300000, halfHour];
export type Lyrics = {lines: Lyric[]; index: number; status: string; failed?: boolean; offset?: number};
const empty = (): Lyrics => ({lines: [], index: -1, status: '', offset: 0});

export class Services {
  readonly life = new Lifetime();
  readonly web = new Web();
  lyrics = empty();
  weather?: Weather;
  weatherDetails?: {hourly: HourlyPoint[]; daily: DailyPoint[]};
  weatherStatus = '';
  private weatherKey = '';
  private weatherUntil = 0;
  private weatherAttempt = 0;
  private weatherValidator: HttpCache = {};
  private calendarAttempt = 0;
  private feedCaches = new Map<string, HttpCache>();
  private feedEvents = new Map<string, CalendarEvent[]>();
  private nativeEvents: CalendarEvent[] = [];
  private icalEvents: CalendarEvent[] = [];
  private lyricCache = new Map<string, {lines: Lyric[]; status: string}>();
  private offsetCache = new Map<string, number>();
  private lastMedia?: Media;
  private song = '';
  private position = 0;
  private lyricOffset = 0;
  private announced = '';

  get lyricPosition() {
    return Math.max(0, this.position + this.lyricOffset);
  }

  shiftLyrics(delta: number) {
    this.lyricOffset =
      delta === 0 ? 0 : Math.max(-15, Math.min(15, Math.round((this.lyricOffset + delta) * 10) / 10));
    this.lyrics.offset = this.lyricOffset;
    if (this.song) {
      this.offsetCache.delete(this.song);
      if (this.lyricOffset !== 0) {
        this.offsetCache.set(this.song, this.lyricOffset);
        if (this.offsetCache.size > 64) {
          const oldest = this.offsetCache.keys().next().value;
          if (oldest !== undefined) this.offsetCache.delete(oldest);
        }
      }
    }
    this.advance();
    this.changed('lyrics');
  }

  constructor(
    private planner: Planner,
    private path: string,
    private changed: (domain: 'lyrics' | 'weather' | 'calendar') => void,
  ) {}

  watchReleases(notify: (version: string) => void) {
    this.life.cancel('release');
    this.web.cancel('release');
    if (!this.planner.settings.get_boolean('update-alerts')) return;
    const check = () => {
      this.life.after('release', 86400000, check);
      void this.web.run(
        'release',
        (cancel) => checkRelease(cancel, (url, c) => this.web.get(url, c, {maxBytes: 256 * 1024})),
        (version) => {
          if (version && this.announced !== version) {
            this.announced = version;
            notify(version);
          }
        },
        () => {
          // Offline sessions or temporary network errors should only be reported
          // on an explicit check in Preferences.
        },
      );
    };
    this.life.after('release', 10000, check);
  }

  updateMedia(media?: Media) {
    this.lastMedia = media;
    this.position = media?.position ?? 0;
    const enabled = this.planner.settings.get_boolean('enable-lyrics');
    const key =
      enabled && media && media.track !== '/preview' && media.artist !== 'Unknown artist'
        ? JSON.stringify([media.title, media.artist, Math.round(media.length)])
        : '';
    if (key === this.song) return this.advance();
    this.song = key;
    this.lyricOffset = key ? (this.offsetCache.get(key) ?? 0) : 0;
    this.web.cancel('lyrics');
    this.life.cancel('lyrics');
    this.lyrics = {...empty(), offset: this.lyricOffset};
    if (!media || !key) return true;
    const cached = this.lyricCache.get(key);
    if (cached) {
      this.lyricCache.delete(key);
      this.lyricCache.set(key, cached);
      this.lyrics.lines = cached.lines;
      this.lyrics.status = cached.status;
      this.advance();
      return true;
    }
    const title = encodeURIComponent(media.title.slice(0, 320));
    const artist = encodeURIComponent(media.artist.slice(0, 240));
    const duration = Math.round(media.length);
    this.lyrics.status = 'Looking for synced lyrics…';
    this.life.after('lyrics', 450, () => {
      void this.web.run(
        'lyrics',
        async (cancel) => {
          type Match = {
            duration: number;
            syncedLyrics?: string;
            plainLyrics?: string;
            instrumental?: boolean;
          };
          const pickMatch = (data: unknown): {match?: Match; fromArray: boolean} => {
            if (Array.isArray(data)) {
              const matches = (data as Match[])
                .filter((match) => !duration || Math.abs(match.duration - duration) <= 6)
                .sort((a, b) => Math.abs(a.duration - duration) - Math.abs(b.duration - duration));
              return {
                match: matches.find((m) => typeof m.syncedLyrics === 'string' && m.syncedLyrics) ?? matches[0],
                fromArray: true,
              };
            }
            if (data && typeof data === 'object') return {match: data as Match, fromArray: false};
            throw new WebError('Lyrics unavailable.');
          };
          let exact: Match | undefined;
          if (duration > 0) {
            try {
              const exactUrl =
                'https://lrclib.net/api/get?track_name=' +
                title +
                '&artist_name=' +
                artist +
                '&duration=' +
                duration;
              const got = pickMatch(JSON.parse(await this.web.get(exactUrl, cancel, {maxBytes: 256 * 1024})));
              if (got.fromArray || (typeof got.match?.syncedLyrics === 'string' && got.match.syncedLyrics)) {
                return {
                  lines: parseLyrics(got.match?.syncedLyrics ?? ''),
                  plain: got.match?.plainLyrics?.slice(0, 12000),
                  instrumental: got.match?.instrumental,
                };
              }
              exact = got.match;
            } catch (error) {
              if (cancel.is_cancelled()) throw error;
              // Fall back to /api/search if /api/get returns 404 or fails.
            }
          }
          const url = 'https://lrclib.net/api/search?track_name=' + title + '&artist_name=' + artist;
          let match = exact;
          try {
            const searched = pickMatch(
              JSON.parse(await this.web.get(url, cancel, {maxBytes: 1024 * 1024})),
            );
            if (
              (typeof searched.match?.syncedLyrics === 'string' && searched.match.syncedLyrics) ||
              !match
            )
              match = searched.match;
          } catch (error) {
            if (!match) throw error;
          }
          return {
            lines: parseLyrics(match?.syncedLyrics ?? ''),
            plain: match?.plainLyrics?.slice(0, 12000),
            instrumental: match?.instrumental,
          };
        },
        (result) => {
          this.lyrics.lines = result.lines;
          this.lyrics.failed = false;
          this.lyrics.status = result.lines.length
            ? ''
            : result.instrumental
              ? 'Instrumental'
              : result.plain || 'No synced lyrics found on LRCLIB.';
          this.lyricCache.delete(key);
          this.lyricCache.set(key, {lines: this.lyrics.lines, status: this.lyrics.status});
          if (this.lyricCache.size > 24) {
            const oldest = this.lyricCache.keys().next().value;
            if (oldest !== undefined) this.lyricCache.delete(oldest);
          }
          this.advance();
          this.changed('lyrics');
        },
        (message) => {
          this.lyrics.failed = true;
          this.lyrics.status = message;
          this.changed('lyrics');
        },
      );
    });
    return true;
  }

  retryLyrics() {
    if (!this.lastMedia) return;
    this.song = '';
    this.updateMedia(this.lastMedia);
    this.changed('lyrics');
  }

  private advance() {
    const index = lyricIndex(this.lyrics.lines, this.lyricPosition);
    if (index === this.lyrics.index) return false;
    this.lyrics.index = index;
    return true;
  }

  updateWeather(force = false) {
    const s = this.planner.settings;
    const active =
      s.get_boolean('enable-weather') &&
      s.get_boolean('enable-widgets') &&
      widgetPair(s.get_string('widget-left'), s.get_string('widget-right')).includes('weather');
    const {lat, lon} = this.planner.place;
    const query = active ? 'lat=' + lat.toFixed(2) + '&lon=' + lon.toFixed(2) : '';
    const samePlace = query === this.weatherKey;
    if (!force && samePlace && (!active || this.weatherUntil > Date.now())) return;
    this.life.cancel('weather');
    this.web.cancel('weather');
    this.weatherKey = query;
    if (!active || !samePlace) {
      this.weather = undefined;
      this.weatherDetails = undefined;
      this.weatherAttempt = 0;
      this.weatherValidator = {};
    }
    this.weatherStatus = '';
    if (!active) return;
    this.weatherUntil = Date.now() + halfHour;
    this.life.after('weather', force ? 10 : 900, () => {
      void this.web.run(
        'weather',
        async (cancel) => {
          const url = 'https://api.met.no/weatherapi/locationforecast/2.0/compact?' + query;
          const text = await this.web.get(url, cancel, {cache: this.weatherValidator});
          if (this.weatherValidator.notModified && this.weather)
            return {
              data: this.weather,
              details: this.weatherDetails,
              expires: this.weatherValidator.expires,
            };
          const parsed = JSON.parse(text);
          const result = forecast(parsed);
          if (!result) throw new WebError('No forecast for this location.');
          const details = extendedForecast(parsed, result.time, this.planner.place.zone);
          return {data: result, details, expires: this.weatherValidator.expires};
        },
        ({data, details, expires}) => {
          this.weatherAttempt = 0;
          this.weather = data;
          this.weatherDetails = details;
          this.weatherStatus = '';
          const wait = expires ? Math.max(900000, Math.min(7200000, expires - Date.now())) : halfHour;
          this.weatherUntil = Date.now() + wait;
          this.life.after('weather', wait, () => this.updateWeather(true));
          this.changed('weather');
        },
        (message) => {
          const delay = backoff[Math.min(this.weatherAttempt++, backoff.length - 1)];
          this.weatherUntil = Date.now() + delay;
          this.weatherStatus = message;
          this.life.after('weather', delay, () => this.updateWeather(true));
          this.changed('weather');
        },
      );
    });
  }

  retryWeather() {
    this.weatherAttempt = 0;
    this.updateWeather(true);
    this.changed('weather');
  }

  private publishCalendarEvents() {
    const merged: CalendarEvent[] = [];
    const seen = new Set<string>();
    for (const ev of [...this.icalEvents, ...this.nativeEvents]) {
      const key = ev.title + '|' + ev.start + '|' + ev.end;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(ev);
    }
    merged.sort((a, b) => a.start - b.start);
    this.planner.events = merged;
  }

  setNativeEvents(events: CalendarEvent[]) {
    this.nativeEvents = events;
    this.publishCalendarEvents();
    this.changed('calendar');
  }

  updateCalendar(reset = true) {
    const {settings} = this.planner;
    this.life.cancel('calendar');
    this.web.cancel('calendar');
    const active = settings.get_boolean('enable-calendar') && settings.get_boolean('enable-tasks');
    if (!active || reset) {
      this.icalEvents = [];
      this.calendarAttempt = 0;
      this.feedCaches.clear();
      this.feedEvents.clear();
      this.publishCalendarEvents();
    }
    this.planner.calendarStatus = '';
    if (!active) return;
    this.planner.calendarStatus = 'Updating calendars…';
    void this.web.run(
      'calendar',
      async (cancel) => {
        const raw = await this.web.credential('calendar', cancel);
        const feeds = decodeCalendarFeeds(raw).filter((f) => f.enabled);
        if (!feeds.length) throw new WebError('Add an iCal calendar link in Preferences.', 'config');
        const activeIds = new Set(feeds.map((f) => f.id));
        for (const id of this.feedCaches.keys()) if (!activeIds.has(id)) this.feedCaches.delete(id);
        for (const id of this.feedEvents.keys()) if (!activeIds.has(id)) this.feedEvents.delete(id);
        const fetched = await Promise.all(
          feeds.map(async (feed) => {
            const cache = this.feedCaches.get(feed.id) ?? {};
            this.feedCaches.set(feed.id, cache);
            try {
              const data = await this.web.get(feed.url, cancel, {
                maxBytes: 8 * 1024 * 1024,
                cache,
                publicOnly: true,
              });
              return {feed, data, notModified: !!cache.notModified, ok: true as const};
            } catch (error) {
              return {feed, error, ok: false as const};
            }
          }),
        );
        if (cancel.is_cancelled()) return null;
        const failedNames: string[] = [];
        const batch: {id: string; data: string}[] = [];
        let succeeded = 0;
        let lastError: unknown;
        for (const res of fetched) {
          if (!res.ok) {
            failedNames.push(res.feed.name);
            lastError = res.error;
            continue;
          }
          succeeded++;
          if (!res.notModified) batch.push({id: res.feed.id, data: res.data});
        }
        if (batch.length) {
          const output = await transform(
            ['gjs', '-m', this.path + '/calendar.js'],
            JSON.stringify({feeds: batch}),
            cancel,
            20000,
          );
          const parsed = JSON.parse(output) as {
            results?: Record<string, {events?: CalendarEvent[]; error?: string}>;
          };
          if (!parsed?.results) throw new WebError('Could not read the calendar.');
          for (const item of batch) {
            const feed = feeds.find((f) => f.id === item.id)!;
            const entry = parsed.results[item.id];
            if (Array.isArray(entry?.events)) {
              this.feedEvents.set(
                feed.id,
                entry.events.map((ev) => ({...ev, color: feed.color, calendar: feed.name})),
              );
            } else {
              failedNames.push(feed.name);
              succeeded = Math.max(0, succeeded - 1);
              lastError = new WebError('Could not parse ' + feed.name + '.');
            }
          }
        }
        if (!succeeded && lastError) throw lastError;
        const merged: CalendarEvent[] = [];
        for (const feed of feeds) {
          const list = this.feedEvents.get(feed.id);
          if (list) merged.push(...list);
        }
        merged.sort((a, b) => a.start - b.start);
        return {
          events: merged,
          partialFailure: failedNames.length > 0,
          warning: failedNames.length
            ? 'Could not refresh: ' + failedNames.slice(0, 3).join(', ')
            : '',
        };
      },
      (result) => {
        if (result !== null) {
          this.icalEvents = result.events;
          this.publishCalendarEvents();
          this.planner.calendarStatus = result.warning;
        } else {
          this.planner.calendarStatus = '';
        }
        if (result?.partialFailure) {
          const delay = backoff[Math.min(this.calendarAttempt++, backoff.length - 1)];
          this.life.after('calendar', delay, () => this.updateCalendar(false));
        } else {
          this.calendarAttempt = 0;
          this.life.after('calendar', halfHour, () => this.updateCalendar(false));
        }
        this.changed('calendar');
      },
      (message) => {
        const delay = backoff[Math.min(this.calendarAttempt++, backoff.length - 1)];
        this.planner.calendarStatus = message;
        this.life.after('calendar', delay, () => this.updateCalendar(false));
        this.changed('calendar');
      },
    );
  }

  retryCalendar() {
    this.calendarAttempt = 0;
    this.updateCalendar(false);
    this.changed('calendar');
  }

  destroy() {
    this.life.close();
    this.web.destroy();
    this.lyrics = empty();
  }
}
