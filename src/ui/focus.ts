import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import type St from 'gi://St';
import {Lifetime} from '../core/lifetime';
import {formatTime} from '../core/format';
import {Pomodoro} from '../core/timer';
import type {Planner} from '../core/planner';
import {pop, slideIn} from './compat';
import {action, icon, iconButton, label, row, space, stack} from './widgets';

const now = () => GLib.get_monotonic_time() / 1000;
const presets = [15, 25, 45, 60] as const;

export class Focus {
  readonly actor = stack('mirai-card mirai-control mirai-focus');
  readonly life = new Lifetime();
  private clock = label('25:00', 'mirai-big');
  private title = label('');
  private stats = label('', 'mirai-caption');
  private rounds = label('', 'mirai-caption');
  private toggle = action('Start focus', () => this.play(), 'mirai-primary');
  private extendBtn = action('+5m', () => this.extend(), 'mirai-chip');
  private presetRow = row();
  private dndBtn;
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
    this.dndBtn = iconButton(
      'Toggle Do Not Disturb',
      'notifications-disabled-symbolic',
      () => this.toggleManualDnd(),
      'mirai-small',
    );
    this.dndBtn.visible = !!this.desktopNotifications;
    if (this.desktopNotifications) {
      this.life.signal(
        this.desktopNotifications,
        this.desktopNotifications.connect('changed::show-banners', () => this.syncDndButton()),
      );
    }
    this.extendBtn.visible = false;
    this.presetRow.add_style_class_name('mirai-preset-row');
    for (const mins of presets) {
      this.presetRow.add_child(
        action(
          mins + 'm',
          () => {
            if (this.session.timer.running) return;
            this.session.phase = 'focus';
            this.session.setFocusMinutes(mins);
            this.draw();
          },
          'mirai-preset',
        ),
      );
    }
    this.actor.add_child(
      row(
        icon('alarm-symbolic', 15),
        this.title,
        this.rounds,
        space(),
        this.dndBtn,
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
    this.actor.add_child(row(this.clock, space(), this.extendBtn, this.toggle));
    this.actor.add_child(this.presetRow);
    this.actor.add_child(this.stats);
    this.syncDndButton();
    this.draw();
  }

  private syncDndButton() {
    if (!this.desktopNotifications) return;
    const silenced = !this.desktopNotifications.get_boolean('show-banners');
    this.dndBtn.checked = silenced;
    this.dndBtn.accessible_name = silenced ? 'Do Not Disturb on · Turn off' : 'Turn on Do Not Disturb';
  }

  private toggleManualDnd() {
    if (!this.desktopNotifications) return;
    const current = this.desktopNotifications.get_boolean('show-banners');
    this.savedBanners = undefined;
    this.desktopNotifications.set_boolean('show-banners', !current);
    this.syncDndButton();
  }

  private extend() {
    this.session.timer.extend(300, now());
    const running = this.draw();
    this.changed(running ? this.clock.text : '');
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
    this.syncDndButton();
  }

  configure(key: string) {
    if (key === 'focus-dnd') {
      this.syncDnd(this.session.phase === 'focus' && this.session.timer.running);
      return;
    }
    if (key === 'focus-goal' || key === 'focus-goal-text') {
      this.draw();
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
    const goalText = this.planner.settings.get_string('focus-goal-text').trim();
    const title =
      phase === 'focus'
        ? goalText
          ? 'Focus · ' + goalText.slice(0, 14)
          : 'Focus'
        : phase === 'short'
          ? 'Short break'
          : 'Long break';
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
    this.extendBtn.visible = running;
    this.presetRow.visible = !running && phase === 'focus';
    if (this.presetRow.visible) {
      const activeMin = Math.round(timer.duration / 60);
      for (const [i, child] of this.presetRow.get_children().entries()) {
        const w = child as St.Widget;
        if (presets[i] === activeMin) w.add_style_class_name('mirai-primary');
        else w.remove_style_class_name('mirai-primary');
      }
    }
    const nowDate = new Date();
    const daily = this.planner.getDaily(nowDate);
    const goal = this.planner.settings.get_int('focus-goal');
    const weekMins = this.planner.getWeeklyMinutes(nowDate);
    this.stats.text =
      daily.minutes +
      'm  ·  ' +
      daily.sessions +
      '/' +
      goal +
      ' goal' +
      (weekMins > daily.minutes ? '  ·  ' + weekMins + 'm/7d' : '');
    return running;
  }

  destroy() {
    this.syncDnd(false);
    this.life.close();
  }
}
