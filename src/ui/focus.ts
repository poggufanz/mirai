import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {Lifetime} from '../core/lifetime';
import {formatTime} from '../core/format';
import {Pomodoro} from '../core/timer';
import type {Planner} from '../core/planner';
import {pop, slideIn} from './compat';
import {action, icon, iconButton, label, row, space, stack} from './widgets';

const now = () => GLib.get_monotonic_time() / 1000;

export class Focus {
  readonly actor = stack('mirai-card mirai-control mirai-focus');
  readonly life = new Lifetime();
  private clock = label('25:00', 'mirai-big');
  private title = label('');
  private stats = label('', 'mirai-caption');
  private rounds = label('', 'mirai-caption');
  private toggle = action('Start focus', () => this.play(), 'mirai-primary');
  private session: Pomodoro;
  private desktopNotifications?: Gio.Settings;
  private savedBanners?: boolean;

  constructor(
    private planner: Planner,
    private changed: (time: string, notice?: string) => void,
  ) {
    try {
      this.desktopNotifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    } catch {
      this.desktopNotifications = undefined;
    }
    this.session = this.newSession();
    this.actor.add_child(
      row(
        icon('alarm-symbolic', 15),
        this.title,
        this.rounds,
        space(),
        iconButton(
          'Skip',
          'media-skip-forward-symbolic',
          () => {
            this.session.advance(false);
            this.tick();
          },
          'mirai-small',
        ),
        iconButton(
          'Reset round',
          'view-refresh-symbolic',
          () => {
            this.session.timer.reset();
            this.tick();
          },
          'mirai-small',
        ),
      ),
    );
    this.actor.add_child(row(this.clock, space(), this.toggle));
    this.actor.add_child(this.stats);
    this.draw();
  }

  private options() {
    const s = this.planner.settings;
    return {
      focus: s.get_int('focus-minutes'),
      short: s.get_int('break-minutes'),
      long: s.get_int('long-break-minutes'),
      rounds: s.get_int('round-length'),
    };
  }

  private newSession() {
    return new Pomodoro(this.options());
  }

  private syncDnd(focusRunning: boolean) {
    const notif = this.desktopNotifications;
    if (!notif) return;
    const want = focusRunning && this.planner.settings.get_boolean('focus-dnd');
    if (want) {
      if (this.savedBanners === undefined) {
        const current = notif.get_boolean('show-banners');
        this.savedBanners = current;
        if (current) notif.set_boolean('show-banners', false);
      }
    } else if (this.savedBanners !== undefined) {
      notif.set_boolean('show-banners', this.savedBanners);
      this.savedBanners = undefined;
    }
  }

  configure(key: string) {
    if (key === 'focus-dnd') {
      this.syncDnd(this.session.phase === 'focus' && this.session.timer.running);
      return;
    }
    if (key === 'enable-timer') {
      this.life.cancel('clock');
      this.syncDnd(false);
      this.session = this.newSession();
      this.draw();
      this.changed('');
      return;
    }
    if (['focus-minutes', 'break-minutes', 'long-break-minutes', 'round-length'].includes(key)) {
      if (this.session.timer.running) {
        this.session.options = this.options();
        this.draw();
        return;
      }
      this.life.cancel('clock');
      this.syncDnd(false);
      this.session = this.newSession();
      this.draw();
      this.changed('');
    }
  }

  private play() {
    const timer = this.session.timer;
    if (timer.running) timer.pause(now());
    else timer.start(now());
    this.tick();
  }

  private tick() {
    this.life.cancel('clock');
    let notice;
    const {remaining} = this.session.timer.snapshot(now());
    if (!remaining) {
      const wasFocus = this.session.phase === 'focus';
      if (wasFocus) this.planner.logActivity(0, this.session.options.focus);
      this.session.advance();
      if (this.planner.settings.get_boolean(wasFocus ? 'auto-start-break' : 'auto-start-focus'))
        this.session.timer.start(now());
      notice = wasFocus ? 'Focus complete · Take a break' : 'Break over · Ready to focus';
      if (this.planner.settings.get_boolean('focus-sound')) {
        try {
          global.display.get_sound_player().play_from_theme('complete', 'Focus timer', null);
        } catch {
          /* ignore in headless sessions without sound theme */
        }
      }
    }
    const running = this.draw();
    this.syncDnd(running && this.session.phase === 'focus');
    this.changed(running ? this.clock.text : '', notice);
    if (running) this.life.after('clock', 1000, () => this.tick());
  }

  draw() {
    const {phase, timer, progress, options} = this.session;
    const {remaining, running} = timer.snapshot(now());
    const title = phase === 'focus' ? 'Focus' : phase === 'short' ? 'Short break' : 'Long break';
    const nextRounds = progress + ' / ' + options.rounds;
    if (this.title.text !== title) {
      this.title.text = title;
      slideIn(this.title, 5, 200);
    }
    if (this.rounds.text !== nextRounds) {
      this.rounds.text = nextRounds;
      pop(this.rounds, 1.05, 190);
    }
    this.clock.text = formatTime(remaining);
    const next = running
      ? 'Pause'
      : remaining < timer.duration
        ? 'Resume'
        : phase === 'focus'
          ? 'Start focus'
          : 'Start break';
    this.toggle.label = this.toggle.accessible_name = next;
    const nowDate = new Date();
    const daily = this.planner.getDaily(nowDate);
    const weekMins = this.planner.getWeeklyMinutes(nowDate);
    this.stats.text =
      daily.minutes +
      ' min today  ·  ' +
      daily.sessions +
      (daily.sessions === 1 ? ' session' : ' sessions') +
      (weekMins > daily.minutes ? '  ·  ' + weekMins + ' min / 7d' : '');
    return running;
  }

  destroy() {
    this.syncDnd(false);
    this.life.close();
  }
}
