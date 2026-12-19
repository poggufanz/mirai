import type Gio from 'gi://Gio';
import {
  dailyLog,
  day,
  decodeTasks,
  indexEventsByDay,
  reminders,
  updateLog,
  weeklyMinutes,
  type CalendarEvent,
  type Task,
} from './agenda';
import {schedule, validZone, type Place} from './prayer';
import type {Activity} from './pages';
import {Lifetime} from './lifetime';

export type Reminder = {
  page: Activity;
  title: string;
  detail: string;
  date?: string;
  id?: string;
  current?: () => boolean;
};
export type Notice = {
  title: string;
  detail: string;
  date: Date;
  app?: string;
  icon?: string;
  activate?: () => void;
};

export class Planner {
  readonly life = new Lifetime();
  notifications: Notice[] = [];
  events: CalendarEvent[] = [];
  calendarStatus = '';
  private log = dailyLog('{}');
  private seen = new Map<string, number>();
  private previous = Date.now() - 1500;
  private nextDrink = 0;
  private prayerCache?: {key: string; value: ReturnType<typeof schedule>};
  private eventIndex?: {source: CalendarEvent[]; length: number; map: Map<string, CalendarEvent[]>};
  tasks: Task[] = [];

  constructor(
    readonly settings: Gio.Settings,
    private remind: (item: Reminder) => void,
    private refresh: () => void,
    private pause: () => void,
  ) {
    this.configure('tasks');
    this.configure('daily-log');
    this.configure('water-interval');
  }

  get place(): Place {
    const zone = this.settings.get_string('city-zone');
    return {
      name: this.settings.get_string('city').trim() || 'My location',
      lat: this.settings.get_double('latitude'),
      lon: this.settings.get_double('longitude'),
      zone: validZone(zone) ? zone : Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  }

  prayer(now: Date) {
    const place = this.place;
    const method = this.settings.get_string('prayer-method');
    const hanafi = this.settings.get_boolean('hanafi');
    const minute = Math.floor(+now / 60000);
    const key = JSON.stringify([place, method, hanafi, minute]);
    if (this.prayerCache?.key !== key) this.prayerCache = {key, value: schedule(now, place, method, hanafi)};
    return this.prayerCache.value;
  }

  configure(key: string) {
    if (key === 'tasks') this.tasks = decodeTasks(this.settings.get_string(key));
    if (key === 'daily-log') this.log = dailyLog(this.settings.get_string(key));
    if (key === 'water-interval' || key === 'water-reminders' || key === 'enable-water') this.drinkLater();
    if (key === 'enable-today' && !this.settings.get_boolean(key)) this.notifications = [];
  }

  storeTasks(tasks: Task[]) {
    const data = JSON.stringify(tasks);
    if (new TextEncoder().encode(data).length > 60000 || !this.settings.set_string('tasks', data))
      return false;
    this.tasks = tasks;
    return true;
  }

  getDaily(date = new Date()) {
    return this.log[day(date)] ?? {water: 0, sessions: 0, minutes: 0};
  }

  getWeeklyMinutes(date = new Date()) {
    return weeklyMinutes(this.log, date);
  }

  logActivity(water: number, minutes: number) {
    this.log = updateLog(this.log, new Date(), water, minutes);
    this.settings.set_string('daily-log', JSON.stringify(this.log));
    if (water > 0) this.drinkLater();
  }

  eventsByDay() {
    if (
      !this.eventIndex ||
      this.eventIndex.source !== this.events ||
      this.eventIndex.length !== this.events.length
    ) {
      this.eventIndex = {
        source: this.events,
        length: this.events.length,
        map: indexEventsByDay(this.events),
      };
    }
    return this.eventIndex.map;
  }

  eventsOnDay(date: Date) {
    return this.eventsByDay().get(day(date)) ?? [];
  }

  record(
    title: string,
    detail: string,
    meta?: {app?: string; icon?: string; activate?: () => void},
  ) {
    if (!this.settings.get_boolean('enable-today')) return;
    this.notifications.unshift({
      title: title.slice(0, 256),
      detail: detail.slice(0, 512),
      date: new Date(),
      ...(meta?.app ? {app: meta.app.slice(0, 80)} : {}),
      ...(meta?.icon ? {icon: meta.icon} : {}),
      ...(meta?.activate ? {activate: meta.activate} : {}),
    });
    this.notifications.length = Math.min(20, this.notifications.length);
  }

  private drinkLater() {
    this.nextDrink = Date.now() + this.settings.get_int('water-interval') * 60000;
  }

  tick(now = new Date()) {
    const current = +now;
    // Allow suspend/resume without flooding the user with stale reminders.
    const since = Math.max(this.previous, current - 15 * 60000);
    this.previous = current;
    for (const [id, at] of this.seen) if (at < current - 24 * 3600000) this.seen.delete(id);
    const due = (id: string, time: number) => {
      const key = id + '/' + time;
      if (time <= since || time > current || this.seen.has(key)) return false;
      this.seen.set(key, time);
      return true;
    };
    const enabled = (key: string) => this.settings.get_boolean(key);
    if (enabled('enable-tasks') && enabled('task-reminders')) {
      for (const task of this.tasks) {
        for (const {time, label} of reminders(task))
          if (due(task.id, time))
            this.remind({
              page: 'tasks',
              title: label,
              detail: task.title,
              date: task.date,
              id: task.id,
              current: () =>
                enabled('task-reminders') &&
                this.tasks.some(
                  (item) =>
                    item.id === task.id &&
                    item.title === task.title &&
                    reminders(item).some((alarm) => alarm.time === time),
                ),
            });
      }
    }
    if (enabled('enable-calendar') && enabled('enable-tasks')) {
      const lead = this.settings.get_int('calendar-lead');
      for (const event of this.events) {
        if (event.allDay || !due(event.title, event.start - lead * 60000)) continue;
        this.remind({
          page: 'tasks',
          title: lead ? 'In ' + lead + ' min' : 'Starting now',
          detail: event.title,
          date: day(new Date(event.start)),
          current: () =>
            enabled('enable-calendar') &&
            this.events.some((item) => item.title === event.title && item.start === event.start),
        });
      }
    }
    if (enabled('enable-water') && enabled('water-reminders') && current >= this.nextDrink) {
      this.drinkLater();
      const water = this.getDaily(now).water;
      if (water < this.settings.get_int('water-goal'))
        this.remind({
          page: 'water',
          title: 'Water break',
          detail: water + ' ml today',
          current: () =>
            enabled('water-reminders') &&
            this.getDaily().water === water &&
            water < this.settings.get_int('water-goal'),
        });
    }
    if (enabled('enable-prayer') && (enabled('prayer-reminders') || enabled('prayer-pause'))) {
      const lead = this.settings.get_int('prayer-lead');
      const location = JSON.stringify(this.place);
      const visible = () => enabled('prayer-reminders') && location === JSON.stringify(this.place);
      for (const prayer of this.prayer(now).times) {
        if (enabled('prayer-reminders') && lead && due('before-' + prayer.name, +prayer.at - lead * 60000))
          this.remind({
            page: 'prayer',
            title: prayer.name,
            detail: 'In ' + lead + ' min',
            current: () => visible() && Date.now() < +prayer.at,
          });
        if (due(prayer.name, +prayer.at)) {
          if (enabled('prayer-reminders'))
            this.remind({page: 'prayer', title: prayer.name, detail: 'It’s time to pray', current: visible});
          if (enabled('prayer-pause') && current - +prayer.at < 90000) this.pause();
        }
      }
    }
  }

  start() {
    this.tick();
    this.life.after('minute', 60030 - (Date.now() % 60000), () => {
      this.start();
      this.refresh();
    });
  }

  destroy() {
    this.life.close();
    this.notifications = [];
    this.events = [];
  }
}
