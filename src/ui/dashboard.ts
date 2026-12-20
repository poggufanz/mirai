import St from 'gi://St';
import Clutter from 'gi://Clutter';
import {BarLevel} from 'resource:///org/gnome/shell/ui/barLevel.js';
import {
  calendarDays,
  clock,
  day,
  daysBetween,
  decodeNotes,
  filterNotes,
  moon,
  parseDate,
  shift,
  sortedTasks,
  type QuickNote,
} from '../core/agenda';
import {formatTemp} from '../core/weather';
import {Lifetime} from '../core/lifetime';
import {isLightAppearance, normalizeAppearance} from '../core/surface';
import {pop, slideIn} from './compat';
import {clamp} from '../core/format';
import {activities, widgetPair, widgets, type Activity, type HubSection, type Widget} from '../core/pages';
import type {Planner} from '../core/planner';
import {worldClock, zoneTime} from '../core/prayer';
import type {PeripheralBattery, Power} from '../core/state';
import type {Services} from '../core/services';
import {eventRow} from './tasks';
import type {Focus} from './focus';
import {
  action,
  button,
  center,
  copy,
  entry,
  icon,
  iconButton,
  label,
  listButton,
  row,
  singleLine,
  scrollable,
  space,
  stack,
} from './widgets';

type Tile = {main: string; sub: string; icon: string; page?: Activity; more?: string};

export class Dashboard {
  readonly actor = stack('mirai-hub');
  private controls = row();
  private waterCard = stack('mirai-card mirai-control mirai-water');
  private prayerCard = stack('mirai-card mirai-prayer');
  private glance = row();
  private overview = stack('mirai-today');
  private setupCard = stack('mirai-card mirai-setup-banner');
  private detailView = stack();
  private detail?: Widget;
  private setupStep: number | null = null;
  private editing = false;
  private section?: HubSection;
  private lastWater?: number;
  private notifFilter = '';
  private noteQuery = '';
  private deletedNoteUndo?: {item: QuickNote; index: number};
  private todayScrollY = 0;
  private noteLife = new Lifetime();
  private flushNote?: () => void;

  constructor(
    private planner: Planner,
    private services: Pick<Services, 'weather' | 'weatherDetails' | 'weatherStatus' | 'retryWeather'>,
    private pomodoro: Focus,
    private open: (id: Activity, date?: string) => void,
    private power: () => Power | undefined,
    private resize: () => void,
    private preferences: () => void,
    private focus: (entry?: St.Entry) => void,
    private peripherals: () => PeripheralBattery[] = () => [],
  ) {
    this.controls.add_child(this.pomodoro.actor);
    this.controls.add_child(this.waterCard);
    this.controls.add_style_class_name('mirai-pair');
    this.glance.add_style_class_name('mirai-pair');
    for (const actor of [
      this.controls,
      this.prayerCard,
      this.glance,
      this.overview,
      this.setupCard,
      this.detailView,
    ])
      this.actor.add_child(actor);
  }

  private enabled(id: Activity) {
    return this.planner.settings.get_boolean('enable-' + activities[id].module);
  }

  get expanded() {
    return this.section === 'prayer';
  }

  escape() {
    if (this.setupStep !== null) {
      this.setupStep = null;
      this.draw();
      this.resize();
      return true;
    }
    if (!this.editing) return false;
    this.flushNote?.();
    this.focus();
    this.show('today');
    return true;
  }

  private finishSetup() {
    this.planner.settings.set_boolean('onboarding-complete', true);
    this.setupStep = null;
    this.draw();
    this.resize();
  }

  private showSetup(step: number) {
    this.setupStep = step;
    this.section = undefined;
    this.detail = undefined;
    this.draw();
    slideIn(this.detailView, 6, 220);
    this.resize();
  }

  show(section?: HubSection) {
    if (this.editing) this.flushNote?.();
    const previous = this.section;
    const hadDetail = !!this.detail || this.setupStep !== null;
    this.editing = false;
    this.setupStep = null;
    this.noteLife.cancel('autosave');
    this.flushNote = undefined;
    this.section = section;
    this.detail = undefined;
    this.draw();
    if (section === 'prayer' || previous === 'prayer') slideIn(this.prayerCard, 6, 220);
    else if (section === 'today') slideIn(this.detailView, 6, 220);
    else if (hadDetail || previous === 'today') slideIn(this.actor, 5, 210);
    this.resize();
  }

  draw() {
    if (this.section && !this.enabled(this.section)) {
      if (this.editing) this.focus();
      this.section = undefined;
      this.editing = false;
    }
    if (this.editing) return;
    if (this.detail && !this.enabled('widgets')) this.detail = undefined;
    for (const item of [this.actor, this.prayerCard, this.detailView]) {
      item.remove_all_transitions();
      item.opacity = 255;
      item.translation_y = 0;
    }
    const now = new Date();
    const prayerOpen = this.section === 'prayer';
    const inSetup = this.setupStep !== null;
    const details = !!this.detail || this.section === 'today' || inSetup;
    const timer = this.enabled('timer'),
      water = this.enabled('water');
    this.pomodoro.actor.visible = timer;
    this.waterCard.visible = water;
    this.controls.visible = !details && (timer || water);
    this.prayerCard.visible = !details && this.enabled('prayer');
    this.glance.visible = !details && !prayerOpen && this.enabled('widgets');
    this.overview.visible = !details && !prayerOpen && this.enabled('today');
    this.setupCard.visible =
      !details && !prayerOpen && !this.planner.settings.get_boolean('onboarding-complete');
    this.detailView.visible = details;
    for (const actor of [
      this.waterCard,
      this.prayerCard,
      this.glance,
      this.overview,
      this.setupCard,
      this.detailView,
    ])
      actor.destroy_all_children();
    for (const [card, key] of [
      [this.pomodoro.actor, 'timer'],
      [this.waterCard, 'water'],
      [this.glance, 'widgets'],
    ] as const) {
      if (this.section === key) card.add_style_class_name('mirai-target');
      else card.remove_style_class_name('mirai-target');
    }
    if (inSetup) return this.renderSetup(this.setupStep!);
    if (this.detail) return this.widgetDetails(this.detail, now);
    if (this.section === 'today') return this.today(now);
    if (timer) this.pomodoro.draw();
    if (water) this.water(now);
    if (this.prayerCard.visible) this.prayer(now, prayerOpen);
    if (this.glance.visible) this.widgets(now);
    if (this.overview.visible) this.todaySummary(now);
    if (this.setupCard.visible) {
      const text = singleLine('Setup guide · Lyrics, Clipboard, Weather & Privacy', 'mirai-caption');
      text.x_expand = true;
      this.setupCard.add_child(
        row(
          icon('starred-symbolic', 14),
          text,
          action('Start', () => this.showSetup(0), 'mirai-chip'),
          iconButton('Dismiss setup guide', 'window-close-symbolic', () => this.finishSetup(), 'mirai-small'),
        ),
      );
    }
  }

  private renderSetup(step: number) {
    const s = this.planner.settings;
    const view = this.detailView;
    const titles = ['Step 1 of 3 · Privacy & Style', 'Step 2 of 3 · Activities', 'Step 3 of 3 · Services'];
    view.add_child(
      row(
        iconButton('Back', 'go-previous-symbolic', () => (step > 0 ? this.showSetup(step - 1) : this.show())),
        label(titles[step] ?? titles[0], 'mirai-title'),
        space(),
        iconButton('Dismiss', 'window-close-symbolic', () => this.finishSetup(), 'mirai-small'),
      ),
    );
    const body = stack('mirai-card mirai-detail');
    const toggleRow = (key: string, title: string, detail: string) => {
      const active = s.get_boolean(key);
      const copyBox = stack('mirai-copy');
      copyBox.x_expand = true;
      copyBox.add_child(label(title, 'mirai-label'));
      copyBox.add_child(label(detail, 'mirai-caption', true));
      const toggle = action(
        active ? 'On' : 'Off',
        () => {
          s.set_boolean(key, !active);
          this.showSetup(step);
        },
        active ? 'mirai-chip mirai-primary' : 'mirai-chip',
      );
      body.add_child(row(copyBox, toggle));
    };
    if (step === 0) {
      toggleRow('privacy-hide-capture', 'Hide in screenshots & recordings', 'Conceal the notch while capturing');
      toggleRow('privacy-hide-share', 'Hide during screen sharing', 'Conceal during calls and shares');
      toggleRow('hover-expand', 'Open on hover', 'Expand when resting the pointer on the clock');
      const currentStyle = s.get_string('appearance');
      const styleRow = row(label('Style', 'mirai-label'), space());
      for (const [id, name] of [
        ['sky-solid', 'Sky Solid'],
        ['sky-glass', 'Sky Glass'],
        ['black', 'Black'],
        ['glass', 'Glass'],
      ] as const) {
        styleRow.add_child(
          action(
            name,
            () => {
              s.set_string('appearance', id);
              this.showSetup(step);
            },
            currentStyle === id ? 'mirai-chip mirai-primary' : 'mirai-chip',
          ),
        );
      }
      body.add_child(styleRow);
    } else if (step === 1) {
      toggleRow('enable-lyrics', 'Synced lyrics', 'Look up lyrics via LRCLIB');
      toggleRow('enable-clipboard', 'Clipboard history', 'Persist text and images locally');
      toggleRow('enable-weather', 'Local weather', 'Show MET Norway forecasts in Hub');
      toggleRow('focus-dnd', 'Do Not Disturb in Focus', 'Mute banners while focusing');
    } else {
      body.add_child(
        label(
          'Connect calendars (Google, Nextcloud, Fastmail, Outlook), configure Ollama or OpenAI-compatible AI, and customize global shortcuts in Preferences.',
          'mirai-muted',
          true,
        ),
      );
      body.add_child(
        row(
          action(
            'Open Preferences',
            () => {
              this.finishSetup();
              this.preferences();
            },
            'mirai-chip',
          ),
          space(),
        ),
      );
    }
    view.add_child(body);
    const nav = row(
      step > 0 ? action('Back', () => this.showSetup(step - 1), 'mirai-chip') : space(),
      space(),
      step < 2
        ? action('Next', () => this.showSetup(step + 1), 'mirai-primary')
        : action('Finish', () => this.finishSetup(), 'mirai-primary'),
    );
    view.add_child(nav);
  }

  private tile(id: Widget, now: Date): Tile {
    const {settings, place} = this.planner;
    const daily = this.planner.getDaily(now);
    const mins = (n: number) => (n >= 60 ? Math.floor(n / 60) + ' h ' + (n % 60) + ' min' : n + ' min');
    switch (id) {
      case 'water': {
        const goal = settings.get_int('water-goal');
        return {
          main: daily.water + ' ml',
          sub: Math.round((daily.water * 100) / goal) + '% of ' + goal + ' ml',
          icon: 'weather-showers-symbolic',
          page: 'water',
        };
      }
      case 'tasks': {
        const week = calendarDays(now, false).map(day);
        const tasks = this.planner.tasks.filter((t) => week.includes(t.date));
        const count = tasks.filter((t) => !t.done && t.date === day(now)).length;
        const upcoming = sortedTasks(tasks, day(now), false).find((t) => !t.done);
        return {
          main: count + ' today',
          sub: upcoming
            ? (upcoming.start ? upcoming.start + '  ' : '') + upcoming.title
            : tasks.filter((t) => t.done).length + ' completed this week',
          icon: 'view-list-symbolic',
          page: 'tasks',
        };
      }
      case 'prayer': {
        const next = this.planner.prayer(now).next;
        return {
          main: next ? next.name + '  ' + zoneTime(next.at, place.zone) : '—',
          sub: place.name + (next ? ' · in ' + mins(Math.ceil((+next.at - +now) / 60000)) : ''),
          icon: 'weather-clear-night-symbolic',
          page: 'prayer',
        };
      }
      case 'timer':
        return {
          main: mins(daily.minutes),
          sub: daily.sessions + ' sessions today',
          icon: 'alarm-symbolic',
          page: 'timer',
        };
      case 'battery': {
        const battery = this.power();
        const extras = this.peripherals();
        const extraLines = extras.map((p) => p.name + '  ·  ' + p.percent + '%');
        if (!battery) {
          if (extras.length) {
            const first = extras[0];
            return {
              main: first.percent + '%',
              sub: first.name,
              icon: first.icon,
              more: extraLines.join('\n'),
            };
          }
          return {main: 'AC power', sub: 'No battery detected', icon: 'battery-missing-symbolic'};
        }
        const status =
          battery.state === 1 ? 'Charging' : battery.state === 4 ? 'Fully charged' : 'On battery';
        const base = battery.seconds
          ? mins(Math.ceil(battery.seconds / 60)) + (battery.state === 1 ? ' to full' : ' remaining')
          : 'No time estimate available';
        return {
          main: battery.percent + '%',
          sub: status,
          icon: 'battery-good-symbolic',
          more: extraLines.length ? base + '\n' + extraLines.join('\n') : base,
        };
      }
      case 'world': {
        const zones = ['world-zone-one', 'world-zone-two'].map((key) => settings.get_string(key));
        return {
          main: worldClock(now, zones[0]),
          sub: worldClock(now, zones[1]),
          icon: 'preferences-system-time-symbolic',
          more: 'Local time  ' + clock(now) + '  ·  ' + Intl.DateTimeFormat().resolvedOptions().timeZone,
        };
      }
      case 'moon': {
        const phase = moon(now);
        return {
          main: phase.phase,
          sub: phase.light + '% illuminated',
          icon: 'weather-clear-night-symbolic',
          more: phase.fullIn ? 'Full moon in about ' + phase.fullIn + ' days' : 'Full moon today',
        };
      }
      case 'countdown': {
        const raw = settings.get_string('countdown-date');
        const date = raw ? parseDate(raw) : new Date(now.getFullYear() + 1, 0, 1);
        const left = date ? daysBetween(now, date) : 0;
        return {
          main: !date
            ? 'Invalid date'
            : !left
              ? 'Today'
              : Math.abs(left) + (left < 0 ? ' days ago' : ' days'),
          sub: settings.get_string('countdown-name'),
          icon: 'x-office-calendar-symbolic',
          more: date?.toLocaleDateString(undefined, {dateStyle: 'full'}) ?? 'Set a date in Preferences.',
        };
      }
      case 'weather': {
        const weather = this.services.weather;
        const unit = settings.get_string('weather-unit');
        return {
          main: weather ? formatTemp(weather.degrees, unit) : place.name,
          sub: weather
            ? weather.description + '  ·  ' + formatTemp(weather.high, unit) + ' / ' + formatTemp(weather.low, unit)
            : settings.get_boolean('enable-weather')
              ? this.services.weatherStatus || 'Getting forecast…'
              : 'Enable weather in Preferences',
          more:
            place.name +
            '  ·  MET Norway, CC BY 4.0' +
            (weather ? '  ·  ' + clock(new Date(weather.time)) : ''),
          icon: weather?.icon ?? 'weather-few-clouds-symbolic',
        };
      }
    }
  }

  private widgetDetails(id: Widget, now: Date) {
    const tile = this.tile(id, now);
    const view = this.detailView;
    view.add_child(
      row(
        iconButton('Back', 'go-previous-symbolic', () => this.show()),
        label(widgets[id], 'mirai-title'),
        space(),
        icon(tile.icon, 20),
      ),
    );
    const content = stack('mirai-card mirai-detail');
    content.add_child(label(tile.main, 'mirai-tile-title', true));
    content.add_child(label(tile.sub, 'mirai-label', true));
    if (id === 'weather') {
      const unit = this.planner.settings.get_string('weather-unit');
      const details = this.services.weatherDetails;
      if (details?.hourly.length) {
        const hourlyRow = row();
        hourlyRow.add_style_class_name('mirai-forecast-row');
        for (const pt of details.hourly.slice(0, 4)) {
          const slot = stack('mirai-forecast-slot');
          slot.x_expand = true;
          slot.add_child(label(clock(new Date(pt.time)), 'mirai-caption'));
          slot.add_child(icon(pt.icon, 16));
          slot.add_child(label(formatTemp(pt.degrees, unit), 'mirai-label'));
          hourlyRow.add_child(slot);
        }
        content.add_child(hourlyRow);
      }
      if (details?.daily.length) {
        const dailyList = stack('mirai-list');
        for (const d of details.daily.slice(0, 5)) {
          const line = row(
            label(d.day, 'mirai-caption'),
            space(),
            icon(d.icon, 14),
            label(formatTemp(d.high, unit) + ' / ' + formatTemp(d.low, unit), 'mirai-caption'),
          );
          dailyList.add_child(line);
        }
        content.add_child(dailyList);
      }
    }
    if (tile.more) content.add_child(label(tile.more, 'mirai-muted', true));
    view.add_child(content);
    const footer = row(space());
    if (id === 'weather')
      footer.add_child(action('Refresh', () => this.services.retryWeather(), 'mirai-chip'));
    footer.add_child(action('Widget settings', this.preferences, 'mirai-chip'));
    view.add_child(footer);
  }

  private widgets(now: Date) {
    const s = this.planner.settings;
    const ids = widgetPair(s.get_string('widget-left'), s.get_string('widget-right'));
    for (const id of ids) {
      const tile = this.tile(id, now);
      const b = button(
        widgets[id],
        () => {
          if (tile.page && this.enabled(tile.page)) this.open(tile.page);
          else {
            this.detail = id;
            this.draw();
            slideIn(this.detailView, 6, 220);
            this.resize();
          }
        },
        'mirai-card mirai-tile',
      );
      b.width = 0;
      b.x_expand = b.y_expand = true;
      b.y_align = Clutter.ActorAlign.FILL;
      const body = stack('mirai-tile-body');
      const heading = row(icon(tile.icon, 14), label(widgets[id], 'mirai-caption'), space());
      body.add_child(heading);
      body.add_child(singleLine(tile.main, 'mirai-tile-title'));
      body.add_child(singleLine(tile.sub, 'mirai-caption'));
      b.set_child(body);
      this.glance.add_child(b);
    }
  }

  private todaySummary(now: Date) {
    const note = this.planner.settings.get_string('note');
    const hideAllDay = this.planner.settings.get_boolean('hide-all-day');
    const tasks = this.enabled('tasks')
      ? sortedTasks(this.planner.tasks, day(now), false).filter((t) => !t.done)
      : [];
    const todayEvents = this.planner.eventsOnDay(now).filter((e) => e.end > +now && (!hideAllDay || !e.allDay));
    const event = todayEvents.find((e) => !e.allDay) ?? todayEvents[0];
    const summary =
      note ||
      event?.title ||
      tasks[0]?.title ||
      this.planner.notifications[0]?.title ||
      'No more events today';
    const date = now.toLocaleDateString(undefined, {weekday: 'short', day: 'numeric', month: 'short'});
    const contents = stack('mirai-tile-body');
    contents.add_child(row(label('Today'), label(date, 'mirai-muted'), space()));
    contents.add_child(singleLine(summary, 'mirai-muted'));
    const link = listButton('Today', () => this.show('today'), row(contents, icon('go-next-symbolic', 14)));
    const noteButton = iconButton('Note', 'document-edit-symbolic', () => this.note(), 'mirai-chip');
    this.overview.add_child(row(link, noteButton));
  }

  private today(now: Date) {
    const showTasks = this.enabled('tasks');
    const end = shift(now, 7);
    end.setHours(0, 0, 0, 0);
    const tasksButton = action('Calendar', () => this.open('tasks', day(now)), 'mirai-chip');
    tasksButton.visible = showTasks;
    this.detailView.add_child(
      row(
        iconButton('Back', 'go-previous-symbolic', () => this.show()),
        label('Today', 'mirai-title'),
        space(),
        tasksButton,
        action('Note', () => this.note(), 'mirai-chip'),
      ),
    );
    const list = stack('mirai-list');
    const note = this.planner.settings.get_string('note');
    if (note) list.add_child(label(note, 'mirai-note', true));
    for (const extra of decodeNotes(this.planner.settings.get_string('notes'))) {
      if (!extra.text && !extra.title) continue;
      if (extra.title) {
        const box = stack('mirai-note');
        box.add_child(label(extra.title, 'mirai-label', true));
        if (extra.text) box.add_child(label(extra.text, 'mirai-muted', true));
        list.add_child(box);
      } else {
        list.add_child(label(extra.text, 'mirai-note', true));
      }
    }
    list.add_child(label('Next seven days', 'mirai-muted'));
    const open = showTasks
      ? this.planner.tasks.filter((t) => !t.done && t.date >= day(now) && t.date < day(end))
      : [];
    let anyAgenda = open.length > 0;
    const hideAllDay = this.planner.settings.get_boolean('hide-all-day');
    const weekDays = Array.from({length: 7}, (_, i) => {
      const d = shift(now, i);
      const dayEvents = this.planner
        .eventsOnDay(d)
        .filter((item) => item.end >= +now && item.start < +end && (!hideAllDay || !item.allDay));
      if (dayEvents.length) anyAgenda = true;
      return {d, key: day(d), tasks: sortedTasks(open, day(d), false), dayEvents};
    });
    if (!anyAgenda) list.add_child(label('No upcoming tasks or events.', 'mirai-caption'));
    for (const {d, key, tasks, dayEvents} of weekDays) {
      if (!tasks.length && !dayEvents.length) continue;
      const goto = () => this.open('tasks', key);
      const date = d.toLocaleDateString(undefined, {weekday: 'long', month: 'short', day: 'numeric'});
      list.add_child(listButton(date, goto, label(date, 'mirai-date'), 'mirai-day-link'));
      for (const e of dayEvents) list.add_child(eventRow(e));
      for (const task of tasks) {
        const title = singleLine(task.title);
        const line = row(title);
        if (task.start) line.add_child(label(task.start, 'mirai-muted'));
        list.add_child(listButton(task.title, goto, line, 'mirai-agenda-row'));
      }
    }
    const clear = action('Clear', () => {
      this.planner.notifications = [];
      this.notifFilter = '';
      this.show('today');
    });
    clear.visible = this.planner.notifications.length > 0;
    list.add_child(row(label('Recent notifications', 'mirai-muted'), space(), clear));
    const apps = [...new Set(this.planner.notifications.map((n) => n.app || n.title).filter(Boolean))];
    if (this.notifFilter && !apps.includes(this.notifFilter)) this.notifFilter = '';
    if (apps.length >= 2) {
      const filterRow = row();
      filterRow.add_style_class_name('mirai-note-tabs');
      filterRow.add_child(
        action(
          'All',
          () => {
            this.notifFilter = '';
            this.show('today');
          },
          !this.notifFilter ? 'mirai-chip mirai-primary' : 'mirai-chip',
        ),
      );
      for (const appName of apps.slice(0, 6)) {
        filterRow.add_child(
          action(
            appName.slice(0, 14),
            () => {
              this.notifFilter = appName;
              this.show('today');
            },
            this.notifFilter === appName ? 'mirai-chip mirai-primary' : 'mirai-chip',
          ),
        );
      }
      const filterScroll = new St.ScrollView({
        hscrollbar_policy: St.PolicyType.EXTERNAL,
        vscrollbar_policy: St.PolicyType.NEVER,
        overlay_scrollbars: true,
        x_expand: true,
      });
      filterScroll.set_child(filterRow);
      list.add_child(filterScroll);
    }
    const visibleNotifs = this.notifFilter
      ? this.planner.notifications.filter((n) => (n.app || n.title) === this.notifFilter)
      : this.planner.notifications;
    if (!visibleNotifs.length) list.add_child(label('No recent notifications.', 'mirai-caption'));
    for (const n of visibleNotifs) {
      const item = stack('mirai-message');
      const title = label(n.title, 'mirai-label', true);
      title.x_expand = true;
      const dismiss = iconButton(
        'Dismiss notification',
        'window-close-symbolic',
        () => {
          this.planner.notifications = this.planner.notifications.filter((x) => x !== n);
          this.show('today');
        },
        'mirai-small',
      );
      const header = row(
        icon(n.icon || 'mail-unread-symbolic', 14),
        title,
        label(clock(n.date), 'mirai-caption'),
        dismiss,
      );
      const body = stack();
      body.add_child(header);
      if (n.app && n.app !== n.title) body.add_child(label(n.app, 'mirai-caption'));
      if (n.detail) body.add_child(label(n.detail, 'mirai-muted', true));
      if (n.activate) {
        const activate = n.activate;
        item.add_child(listButton(n.title, activate, body));
      } else {
        item.add_child(body);
      }
      list.add_child(item);
    }
    const scroll = scrollable(list, 264);
    const adj = list.vadjustment;
    const savedY = this.todayScrollY;
    this.noteLife.cancel('today-scroll');
    adj.connect('notify::value', () => {
      this.todayScrollY = adj.value;
    });
    if (savedY > 0) {
      this.noteLife.after('today-scroll', 16, () => {
        if (adj.upper > adj.page_size) adj.value = Math.min(savedY, adj.upper - adj.page_size);
      });
    }
    this.detailView.add_child(scroll);
  }

  note(index = 0) {
    if (this.editing) this.flushNote?.();
    this.show('today');
    this.editing = true;
    const s = this.planner.settings;
    const extras = decodeNotes(s.get_string('notes'));
    const safeIndex = index > 0 && index <= extras.length ? index : 0;
    const currentExtra = safeIndex > 0 ? extras[safeIndex - 1] : undefined;
    const initial = safeIndex === 0 ? s.get_string('note') : currentExtra!.text;
    const initialTitle = currentExtra?.title ?? '';
    this.detailView.destroy_all_children();
    // Keep body editor as the first St.Entry in detailView.
    const editor = entry('Write a note', initial, 3000);
    editor.clutter_text.set_single_line_mode(false);
    editor.clutter_text.set_line_wrap(true);
    editor.add_style_class_name('mirai-note-editor');
    let titleEntry: St.Entry | undefined;
    const persist = () => {
      const value = editor.text.trim();
      if (safeIndex === 0) {
        if (s.get_string('note') !== value) s.set_string('note', value);
      } else {
        const next = decodeNotes(s.get_string('notes'));
        const item = next[safeIndex - 1];
        if (!item) return;
        const nextTitle = titleEntry ? titleEntry.text.trim().slice(0, 120) : (item.title ?? '');
        const normalizedTitle = nextTitle || undefined;
        if (item.text !== value || item.title !== normalizedTitle) {
          item.text = value;
          item.title = normalizedTitle;
          item.updated = Date.now();
          s.set_string('notes', JSON.stringify(next));
        }
      }
    };
    this.flushNote = persist;
    editor.clutter_text.connect('text-changed', () => {
      this.noteLife.after('autosave', 400, persist);
    });
    const close = () => {
      this.noteLife.cancel('autosave');
      persist();
      this.flushNote = undefined;
      this.focus();
      this.show('today');
    };
    const header = row(
      label('Quick note', 'mirai-title'),
      space(),
      iconButton('Copy note', 'edit-copy-symbolic', () => copy(editor.text), 'mirai-small'),
    );
    if (safeIndex > 0 && currentExtra) {
      const pinned = !!currentExtra.pinned;
      const pinBtn = iconButton(
        pinned ? 'Unpin note' : 'Pin note',
        'view-pin-symbolic',
        () => {
          this.noteLife.cancel('autosave');
          persist();
          const next = decodeNotes(s.get_string('notes'));
          const item = next[safeIndex - 1];
          if (item) {
            item.pinned = !item.pinned;
            s.set_string('notes', JSON.stringify(next));
          }
          this.note(safeIndex);
        },
        'mirai-small',
      );
      pinBtn.checked = pinned;
      header.add_child(pinBtn);
    }
    if (extras.length < 49) {
      header.add_child(
        action(
          '+ New',
          () => {
            this.noteLife.cancel('autosave');
            persist();
            const next = decodeNotes(s.get_string('notes'));
            next.push({id: String(Date.now()), text: '', updated: Date.now()});
            s.set_string('notes', JSON.stringify(next));
            this.note(next.length);
          },
          'mirai-chip',
        ),
      );
    }
    if (safeIndex > 0 && currentExtra) {
      header.add_child(
        iconButton(
          'Delete note',
          'user-trash-symbolic',
          () => {
            this.noteLife.cancel('autosave');
            persist();
            this.flushNote = undefined;
            const next = decodeNotes(s.get_string('notes'));
            const removed = next.splice(safeIndex - 1, 1)[0];
            s.set_string('notes', JSON.stringify(next));
            if (removed) {
              this.deletedNoteUndo = {item: removed, index: safeIndex - 1};
              this.noteLife.after('note-undo', 6000, () => {
                this.deletedNoteUndo = undefined;
                if (this.editing) this.note(0);
              });
            }
            this.note(0);
          },
          'mirai-small',
        ),
      );
    }
    header.add_child(action('Save', close, 'mirai-primary'));
    this.detailView.add_child(header);
    if (this.deletedNoteUndo) {
      const undoBar = row(
        label('Note deleted', 'mirai-caption'),
        space(),
        action(
          'Undo',
          () => {
            const pending = this.deletedNoteUndo;
            if (!pending) return;
            this.noteLife.cancel('note-undo');
            this.deletedNoteUndo = undefined;
            const next = decodeNotes(s.get_string('notes'));
            const at = Math.min(pending.index, next.length);
            next.splice(at, 0, pending.item);
            s.set_string('notes', JSON.stringify(next));
            this.note(at + 1);
          },
          'mirai-chip',
        ),
      );
      undoBar.add_style_class_name('mirai-card');
      this.detailView.add_child(undoBar);
    }
    this.detailView.add_child(editor);
    if (safeIndex > 0) {
      titleEntry = entry('Optional title', initialTitle, 120);
      titleEntry.clutter_text.connect('text-changed', () => {
        this.noteLife.after('autosave', 400, persist);
      });
      this.detailView.add_child(titleEntry);
    }
    if (extras.length > 0) {
      const searchEntry = entry('Search notes…', this.noteQuery, 120);
      searchEntry.add_style_class_name('mirai-note-search');
      const noteList = stack('mirai-list');
      const renderNoteList = () => {
        noteList.destroy_all_children();
        const needle = this.noteQuery.trim().toLowerCase();
        const mainText = s.get_string('note');
        if (!needle || 'main note'.includes(needle) || mainText.toLowerCase().includes(needle)) {
          const title = (mainText.replace(/\s+/g, ' ').trim() || 'Main note').slice(0, 36);
          noteList.add_child(
            action(title, () => this.note(0), safeIndex === 0 ? 'mirai-chip mirai-primary' : 'mirai-chip'),
          );
        }
        const filtered = filterNotes(extras, this.noteQuery);
        for (const {index: extraIdx, note: item} of filtered) {
          const labelText = (
            (item.pinned ? '★ ' : '') +
            (item.title?.trim() || item.text.replace(/\s+/g, ' ').trim() || 'Note ' + (extraIdx + 2))
          ).slice(0, 36);
          noteList.add_child(
            action(
              labelText,
              () => this.note(extraIdx + 1),
              safeIndex === extraIdx + 1 ? 'mirai-chip mirai-primary' : 'mirai-chip',
            ),
          );
        }
      };
      renderNoteList();
      searchEntry.clutter_text.connect('text-changed', () => {
        this.noteQuery = searchEntry.text;
        renderNoteList();
      });
      this.detailView.add_child(searchEntry);
      this.detailView.add_child(scrollable(noteList, 72));
    }
    this.resize();
    this.focus(editor);
  }

  private water(now: Date) {
    const s = this.planner.settings;
    const current = this.planner.getDaily(now).water;
    const goal = s.get_int('water-goal');
    const glass = s.get_int('glass-size');
    const record = (amount: number) => {
      this.planner.logActivity(amount, 0);
      this.draw();
      this.resize();
    };
    const undo = iconButton('Undo drink', 'edit-undo-symbolic', () => record(-glass), 'mirai-small');
    undo.reactive = undo.can_focus = current > 0;
    undo.opacity = current ? 255 : 96;
    const enabled = s.get_boolean('water-reminders');
    const remind = iconButton(
      enabled
        ? 'Reminders every ' + s.get_int('water-interval') + ' min · Turn off'
        : 'Turn on water reminders',
      enabled ? 'preferences-system-notifications-symbolic' : 'notifications-disabled-symbolic',
      () => s.set_boolean('water-reminders', !enabled),
      'mirai-small',
    );
    remind.checked = enabled;
    this.waterCard.add_child(
      row(icon('weather-showers-symbolic', 15), label('Water'), space(), undo, remind),
    );
    const drink = action('+' + glass, () => record(glass), 'mirai-chip');
    drink.accessible_name = 'Drink ' + glass + ' ml';
    const value = label(current + ' ml', 'mirai-big');
    this.waterCard.add_child(row(value, space(), drink));
    if (this.lastWater !== undefined && this.lastWater !== current) pop(value, 1.06, 210);
    this.lastWater = current;
    const meter = new BarLevel({x_expand: true, y_align: center});
    meter.add_style_class_name('mirai-water-meter');
    meter.value = clamp(current / goal, 0, 1);
    const status = current >= goal ? 'Goal reached' : 'of ' + goal + ' ml';
    this.waterCard.add_child(row(meter, label(status, 'mirai-caption')));
  }

  private prayer(now: Date, expanded: boolean) {
    const {today, next, progress, direction} = this.planner.prayer(now);
    const {name, zone} = this.planner.place;
    const time = next ? zoneTime(next.at, zone) : '—';
    const remaining = next ? Math.ceil((+next.at - +now) / 60000) : 0;
    const countdown =
      remaining >= 60 ? Math.floor(remaining / 60) + ' h ' + (remaining % 60) + ' min' : remaining + ' min';
    const title = next ? next.name + '  ' + time : 'Prayer times';
    const sun = icon('weather-clear-symbolic', 16);
    sun.add_style_class_name('mirai-solar');
    const header = row(
      sun,
      label('Prayer'),
      label(title, 'mirai-solar'),
      space(),
      label(next ? 'in ' + countdown : name, 'mirai-muted'),
      icon(expanded ? 'pan-up-symbolic' : 'pan-down-symbolic', 15),
    );
    const toggle = listButton(
      expanded ? 'Collapse Prayer' : 'Expand Prayer',
      () => this.show(expanded ? undefined : 'prayer'),
      header,
      'mirai-prayer-toggle',
    );
    toggle.checked = expanded;
    this.prayerCard.add_child(toggle);
    if (!expanded) return;

    const arc = new St.DrawingArea({style_class: 'mirai-arc', x_expand: true});
    arc.accessible_name =
      'Sunrise ' + zoneTime(today[1].at, zone) + ', sunset ' + zoneTime(today[4].at, zone);
    arc.connect('repaint', (area) => {
      const cr = area.get_context();
      const [width, height] = area.get_surface_size();
      const unit = St.ThemeContext.get_for_stage(global.stage).scale_factor;
      const point = (t: number) =>
        [
          9 * unit + (width - 18 * unit) * t,
          height - 8 * unit - (height - 18 * unit) * 4 * t * (1 - t),
        ] as const;
      const elapsed = clamp(progress, 0, 1);
      const light = isLightAppearance(normalizeAppearance(this.planner.settings.get_string('appearance')));
      cr.setLineWidth(unit);
      cr.moveTo(...point(0));
      cr.lineTo(...point(1));
      if (light) cr.setSourceRGBA(0.08, 0.24, 0.48, 0.16);
      else cr.setSourceRGBA(1, 1, 1, 0.12);
      cr.stroke();
      cr.setLineWidth(2 * unit);
      for (const limit of [1, elapsed]) {
        cr.moveTo(...point(0));
        for (let i = 1; i <= 80; i++) cr.lineTo(...point((limit * i) / 80));
        if (light) cr.setSourceRGBA(0.82, 0.48, 0.05, limit === 1 && elapsed < 1 ? 0.34 : 0.96);
        else cr.setSourceRGBA(1, 0.82, 0.5, limit === 1 && elapsed < 1 ? 0.32 : 0.94);
        cr.stroke();
      }
      cr.arc(...point(elapsed), 5 * unit, 0, 2 * Math.PI);
      if (light) cr.setSourceRGBA(0.82, 0.48, 0.05, 1);
      else cr.setSourceRGBA(1, 0.82, 0.5, 1);
      cr.fill();
      cr.$dispose();
    });
    this.prayerCard.add_child(arc);
    const times = row();
    for (const prayer of today) {
      const active = prayer === next;
      const cell = stack('mirai-prayer-time');
      cell.width = 0;
      cell.add_child(label(prayer.name, active ? 'mirai-solar' : 'mirai-caption'));
      cell.add_child(label(zoneTime(prayer.at, zone), active ? 'mirai-solar' : 'mirai-label'));
      times.add_child(cell);
    }
    this.prayerCard.add_child(times);
    const footer = row(
      icon('find-location-symbolic', 13),
      singleLine(name, 'mirai-muted'),
      label(zone, 'mirai-muted'),
      space(),
      label('Qibla  ' + direction + '°', 'mirai-muted'),
    );
    footer.add_style_class_name('mirai-location');
    this.prayerCard.add_child(footer);
  }

  destroy() {
    this.flushNote?.();
    this.flushNote = undefined;
    this.noteLife.close();
  }
}
