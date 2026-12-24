import {column, motionAllowed} from './compat';
import Shell from 'gi://Shell';
import Meta from 'gi://Meta';
import {Ask} from './ask';
import {Ocr} from '../core/ocr';
import {Services} from '../core/services';
import {Planner, type Reminder} from '../core/planner';
import {activities, available, pages, isPage, pageFor, type Destination} from '../core/pages';
import {
  drawerBudget,
  drawerWidth,
  isFrostedAppearance,
  isLightAppearance,
  normalizeAppearance,
  normalizeMediaArt,
  paint,
} from '../core/surface';
import {Artwork} from './artwork';
import {frostLayer, setFrost} from './frost';
import {Navigation} from './navigation';
import {Tasks} from './tasks';
import {Focus} from './focus';
import {Dashboard} from './dashboard';
import St from 'gi://St';
import Gio from 'gi://Gio';
import Clutter from 'gi://Clutter';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {activeMeeting, type CalendarEvent} from '../core/agenda';
import {compactLyricMaxSide, geometry, notchWidth} from '../core/format';
import {Lifetime} from '../core/lifetime';
import {
  needsAudioSpectrum,
  needsMediaClock,
  normalizeState,
  privacyHideReason,
  view,
  type Tab,
  type Debug,
  type View,
} from '../core/state';
import {MprisController, type Media} from '../core/mpris';
import {AudioSpectrum} from '../core/spectrum';
import {meter, PowerMonitor, SystemController, type Hud} from '../core/system';
import {action, copy, icon, iconButton, label, row, scrollable, space, stack} from './widgets';
import {MediaCard} from './media';
import {DateBar} from './dateBar';
import {QuickShelf} from './shelf';
import {Capture} from './capture';

const demo: Media = {
  title: 'Paper Sky',
  artist: 'Lumen Coast',
  playing: true,
  position: 106,
  length: 243,
  art: '',
  track: '/preview',
  previous: false,
  next: false,
  toggle: false,
  seekable: false,
};

function preview(state: Debug): Hud | undefined {
  switch (state) {
    case 'volume':
      return meter(state, 0.68);
    case 'brightness':
      return meter(state, 0.82);
    case 'battery':
      return {
        kind: state,
        icon: 'battery-good-charging-symbolic',
        title: 'Charging',
        detail: '84%',
        level: 0.84,
      };
    case 'notification':
      return {
        kind: state,
        icon: 'mail-unread-symbolic',
        title: 'Calendar',
        detail: 'Design review starts in 10 minutes',
      };
    default:
      return undefined;
  }
}

export class Notch {
  readonly actor = new St.Bin({
    name: 'mirai-notch',
    style_class: 'mirai-notch',
    reactive: false,
    visible: false,
    clip_to_allocation: true,
    track_hover: true,
    x_align: Clutter.ActorAlign.FILL,
    y_align: Clutter.ActorAlign.FILL,
  });
  private life = new Lifetime();
  private content = new St.BoxLayout({
    style_class: 'mirai-surface',
    ...column,
    x_expand: true,
    y_expand: true,
    x_align: Clutter.ActorAlign.FILL,
    y_align: Clutter.ActorAlign.FILL,
    clip_to_allocation: true,
  });
  private surface = new St.Widget({
    layout_manager: new Clutter.BinLayout(),
    x_expand: true,
    y_expand: true,
  });
  private frost = frostLayer();
  private panel = new St.BoxLayout({...column, style_class: 'mirai-panel'});
  private grab?: Clutter.Grab;
  private navigation: Navigation;
  private planner: Planner;
  private services: Services;
  private artwork: Artwork;
  private ask: Ask;
  private preferences: () => void;
  private ocr: Ocr;
  private spectrum: AudioSpectrum;
  private shortcuts = new Set<string>();
  private playerCount = 0;
  private tasks: Tasks;
  private pomodoro: Focus;
  private dashboard: Dashboard;
  private capture: Capture;
  private power = new PowerMonitor(
    (hud) => {
      if (this.system) this.showSystem(hud);
    },
    () => this.refresh('power'),
  );
  private body = new St.BoxLayout({...column, x_expand: true});
  private viewport = scrollable(this.body);
  private reminders: (Reminder & {expires: number})[] = [];
  private currentReminder?: Reminder;
  private available(page: Tab) {
    return available(page, (name) => this.settings.get_boolean('enable-' + name));
  }

  private get saving() {
    return this.settings.get_boolean('battery-saver') && this.power.power?.state === 2;
  }
  private empty = stack('mirai-card mirai-detail');
  private disabled = stack('mirai-card mirai-detail');
  private disabledTitle = label('', 'mirai-title', true);
  private player?: MprisController;
  private system?: SystemController;
  private media?: Media;
  private readonly demo: Media;
  private hud?: Hud;
  private hudQueue: Hud[] = [];
  private focus = '';
  private tab: Tab | null = null;
  private debug: Debug = 'live';
  private pinned = false;
  private hidden = false;
  private last?: View;
  private anchor?: number;
  private layoutKey = '';
  private shelfEnabled = true;
  private recordingHandles = new Set<unknown>();
  private activeMonitorLife?: Lifetime;
  private nativeCalLife?: Lifetime;
  private dismissedMeetingKey = '';
  private emptySetupBtn?: St.Button;
  private privacyIndicator?: St.Button;
  private lastMotionTime = 0;
  private lastMotionX = -999;
  private lastMotionY = -999;
  private resize = () => this.life.after('resize', 16, () => this.relayout());
  private card = new MediaCard(
    async (method, value) => {
      if (this.debug === 'live') await this.player?.control(method, value);
    },
    () => this.player?.cycle(),
    this.resize,
    () => this.services.retryLyrics(),
    (delta) => this.services.shiftLyrics(delta),
    () => this.settings.get_boolean('media-app-volume'),
    (next) => this.settings.set_boolean('media-app-volume', next),
    () => this.raisePlayer(),
  );
  private bar = new DateBar(
    this.card,
    (target) => this.open(this.available(pageFor(target)) ? target : undefined),
    () => this.dismissMeeting(),
  );
  private shelf: QuickShelf;
  private theme = St.ThemeContext.get_for_stage(global.stage);

  constructor(
    private settings: Gio.Settings,
    private path: string,
    preferences: () => void,
  ) {
    this.demo = {...demo, art: Gio.File.new_for_path(path + '/paper-sky.svg').get_uri()};
    const prefs = (this.preferences = () => {
      this.close();
      preferences();
    });
    const {resize} = this;
    this.shelf = new QuickShelf(
      settings,
      path,
      () => this.startOcr(),
      () => this.close(),
      resize,
      (joined) => this.syncShelfJoin(joined),
      (bytes) => {
        if (this.hidden || this.locked || !this.settings.get_boolean('enable-ocr')) return;
        this.close();
        void this.ocr.recognizeBytes(bytes, this.settings.get_string('ocr-language'));
      },
    );
    this.navigation = new Navigation(
      (id) => this.open(id, this.tab ? this.pinned : true),
      prefs,
      () => this.close(),
    );
    this.planner = new Planner(
      settings,
      (reminder) => this.remind(reminder),
      () => this.refresh('planner'),
      () => this.player?.pause(),
    );
    this.services = new Services(this.planner, path, (domain) => this.refresh(domain));
    this.artwork = new Artwork(
      this.services.web,
      (cover) => this.card.artwork(cover),
      () => this.life.after('artwork', 16, () => this.render()),
    );
    this.ask = new Ask(
      settings,
      this.services.web,
      resize,
      () => {
        if (this.tab === 'ask') this.edit(this.ask.input);
      },
      prefs,
    );
    this.ocr = new Ocr(path, (detail, result, failed) => {
      if (this.life.closed || !settings.get_boolean('enable-ocr') || this.locked) return;
      if (result) {
        copy(result);
        this.shelf.recognized(result);
      } else if (failed) {
        this.shelf.ocrError(detail);
      }
      this.flash({
        kind: 'notification',
        title: 'Smart OCR',
        detail,
        icon: failed ? 'dialog-warning-symbolic' : 'edit-copy-symbolic',
        action: (result || failed) && this.available('shelf') ? () => this.open('shelf') : undefined,
      });
    });
    this.spectrum = new AudioSpectrum(
      path,
      (levels) => this.card.setSpectrumLevels(levels),
      (live) => {
        this.card.setSpectrumLive(live);
        if (!live && !this.life.closed)
          this.card.animate(!!this.media?.playing, this.card.waves.visible && !this.hidden && !this.saving);
      },
    );
    this.capture = new Capture(
      () => this.close(),
      () => {
        this.open('hub', true, true);
        this.dashboard.show('capture');
      },
      (entry) => this.edit(entry),
      this.resize,
    );
    const edit = (entry?: St.Entry) => this.edit(entry);
    this.tasks = new Tasks(this.planner, resize, edit, () => this.services.retryCalendar(), prefs);
    this.pomodoro = new Focus(this.planner, (time, notice) => {
      const wasActive = !!this.focus;
      this.focus = time;
      if (notice) this.remind({page: 'timer', title: 'Focus timer', detail: notice});
      if (wasActive === !!time && !notice) {
        if (this.last === 'focus' && !this.hidden) this.bar.setFocusText(time);
      } else {
        this.render();
      }
    });
    this.dashboard = new Dashboard(
      this.planner,
      this.services,
      this.pomodoro,
      (id, date) => {
        this.open(id, this.tab ? this.pinned : true);
        if (id === 'tasks' && this.tab === 'tasks') this.tasks.open(date);
      },
      () => this.power.power,
      resize,
      prefs,
      edit,
      () => this.power.peripherals,
      path,
      this.capture,
    );
    this.emptySetupBtn = action(
      'Setup guide',
      () => {
        this.open('hub', true, true);
        this.dashboard.showSetup(0);
      },
      'mirai-chip',
    );
    this.empty.add_child(
      row(icon('audio-x-generic-symbolic', 18), label('Nothing playing', 'mirai-title'), space(), this.emptySetupBtn),
    );
    this.empty.add_child(label('Start music or a podcast to control it here.', 'mirai-muted', true));
    this.disabled.add_child(this.disabledTitle);
    this.disabled.add_child(
      row(
        label('Choose activities in Preferences.', 'mirai-muted', true),
        space(),
        action('Preferences', prefs, 'mirai-chip'),
      ),
    );
    this.surface.add_child(this.frost);
    this.surface.add_child(this.content);
    this.actor.set_child(this.surface);
    this.panel.add_child(this.navigation.actor);
    for (const actor of [
      this.card.actor,
      this.empty,
      this.shelf.actor,
      this.disabled,
      this.tasks.actor,
      this.dashboard.actor,
      this.ask.actor,
    ])
      this.body.add_child(actor);
    this.panel.add_child(this.viewport);
    this.content.add_child(this.panel);
  }

  private get locked() {
    return (Main.sessionMode as typeof Main.sessionMode & {isLocked: boolean}).isLocked;
  }

  private raisePlayer() {
    if (this.player && this.media?.canRaise) {
      void this.player.control('Raise');
      return;
    }
    try {
      const appSys = Shell.AppSystem.get_default();
      const entry = this.media?.desktopEntry;
      const source = this.player?.source;
      const app =
        (entry ? appSys.lookup_app(entry.endsWith('.desktop') ? entry : entry + '.desktop') : null) ??
        (entry ? appSys.lookup_desktop_wmclass(entry) : null) ??
        (source ? appSys.lookup_app(source + '.desktop') : null) ??
        (source ? appSys.lookup_desktop_wmclass(source) : null);
      if (app) {
        this.close();
        app.activate();
      }
    } catch {
      /* App lookup is best-effort. */
    }
  }

  private startOcr() {
    if (this.hidden || this.locked || !this.settings.get_boolean('enable-ocr')) return;
    this.close();
    this.life.cancel('hover');
    void this.ocr.start(this.settings.get_string('ocr-language'));
  }

  private binding(name: string, enabled: boolean, action: () => void) {
    if (enabled === this.shortcuts.has(name)) return;
    if (enabled) {
      Main.wm.addKeybinding(name, this.settings, Meta.KeyBindingFlags.NONE, Shell.ActionMode.NORMAL, action);
      this.shortcuts.add(name);
    } else {
      Main.wm.removeKeybinding(name);
      this.shortcuts.delete(name);
    }
  }

  private edit(entry?: St.Entry) {
    this.life.cancel('focus-entry');
    if (!entry) {
      if (this.grab) Main.popModal(this.grab);
      this.grab = undefined;
      return;
    }
    if (this.hidden || !this.actor.mapped) return;
    this.pinned = true;
    this.life.cancel('hover');
    this.grab ??= Main.pushModal(this.actor, {actionMode: Shell.ActionMode.POPUP});
    // Wait until Clutter has allocated the editor and its input method has a cursor rectangle.
    this.life.after('focus-entry', 35, () => {
      if (this.grab && entry.mapped) entry.clutter_text.grab_key_focus();
    });
  }

  private refresh(domain: 'all' | 'power' | 'planner' | 'lyrics' | 'weather' | 'calendar' = 'all') {
    if (this.life.closed) return;
    if (domain === 'lyrics') {
      if (this.card.actor.visible || this.last === 'media') this.render();
      return;
    }
    if (domain === 'weather') {
      if (this.tab === 'hub' && this.settings.get_boolean('enable-widgets')) this.dashboard.draw('weather');
      this.render();
      return;
    }
    if (domain === 'calendar') {
      if (this.tab === 'tasks' && this.available('tasks')) this.tasks.draw();
      if (this.tab === 'hub') this.dashboard.draw();
      this.render();
      return;
    }
    if (domain === 'all' || domain === 'planner') this.services.updateWeather();
    if (domain !== 'power' && this.tab === 'tasks' && this.available('tasks')) this.tasks.draw();
    if (this.tab === 'hub') {
      if (domain === 'power') {
        if (this.settings.get_boolean('enable-widgets')) this.dashboard.draw('power');
      } else {
        this.dashboard.draw();
      }
    }
    this.render();
  }

  private showSystem(h: Hud) {
    const key = h.kind === 'notification' ? 'banners' : h.kind;
    if (!this.settings.get_boolean('notify-' + key)) return false;
    if (h.activate) this.planner.record(h.title, h.detail, {app: h.app, icon: h.icon, activate: h.activate});
    return this.flash(h);
  }

  private remind(item: Reminder) {
    this.planner.record(item.title, item.detail);
    this.reminders.push({...item, expires: Date.now() + 15 * 60000});
    if (this.reminders.length > 10) this.reminders.shift();
    this.presentReminder();
  }

  private relevant(item: Reminder) {
    return this.settings.get_boolean('enable-' + activities[item.page].module) && (item.current?.() ?? true);
  }

  private presentReminder() {
    if (this.tab || this.hidden || this.hud || !this.reminders.length) return;
    this.reminders = this.reminders.filter((item) => item.expires > Date.now() && this.relevant(item));
    const item = this.reminders[0];
    if (!item) return;
    const action = () => {
      this.open(item.page);
      if (this.tab === 'tasks') this.tasks.open(item.date, item.id);
    };
    if (
      this.flash({
        kind: 'notification',
        title: item.title,
        detail: item.detail,
        icon: activities[item.page].icon,
        action,
      })
    )
      this.currentReminder = this.reminders.shift();
  }

  start() {
    Main.layoutManager.addChrome(this.actor, {trackFullscreen: false, affectsStruts: false});
    this.life.own(() => Main.layoutManager.removeChrome(this.actor));
    const sync = () => this.syncVisibility();
    const layout = Main.layoutManager as typeof Main.layoutManager & {
      connect(signal: 'monitors-changed', callback: () => void): number;
    };
    this.life.signal(
      layout,
      layout.connect('monitors-changed', () => {
        this.anchor = undefined;
        sync();
      }),
    );
    this.life.signal(global.display, global.display.connect('in-fullscreen-changed', sync));
    this.life.signal(layout.panelBox, layout.panelBox.connect('notify::height', sync));
    this.life.signal(Main.messageTray, Main.messageTray.connect('notify::visible', sync));
    const screenshot = (
      Main as typeof Main & {
        screenshotUI?: {
          visible?: boolean;
          screencast_in_progress?: boolean;
          connect(signal: string, callback: () => void): number;
          disconnect(id: number): void;
        };
      }
    ).screenshotUI;
    if (screenshot) {
      this.life.signal(screenshot, screenshot.connect('notify::visible', sync));
      this.life.signal(screenshot, screenshot.connect('notify::screencast-in-progress', sync));
    }
    const statusArea = Main.panel.statusArea as Record<
      string,
      {visible?: boolean; connect?(signal: string, cb: () => void): number; disconnect?(id: number): void} | undefined
    >;
    for (const indicatorName of ['screenRecording', 'screenSharing']) {
      const indicator = statusArea[indicatorName];
      if (indicator?.connect && indicator?.disconnect) {
        this.life.signal(
          indicator as {connect(s: string, cb: () => void): number; disconnect(id: number): void},
          indicator.connect('notify::visible', sync),
        );
      }
    }
    const remoteAccess = (
      global.backend as typeof global.backend & {
        get_remote_access_controller?(): {
          connect(signal: string, cb: (...args: unknown[]) => void): number;
          disconnect(id: number): void;
        } | null;
      }
    )?.get_remote_access_controller?.();
    if (remoteAccess) {
      const handleCleanups: (() => void)[] = [];
      this.life.signal(
        remoteAccess,
        remoteAccess.connect('new-handle', (_ctrl: unknown, handle: unknown) => {
          const h = handle as {
            is_recording?: boolean;
            connect?(signal: string, cb: () => void): number;
            disconnect?(id: number): void;
          };
          if (!h?.is_recording) return;
          this.recordingHandles.add(h);
          const id = h.connect?.('stopped', () => {
            this.recordingHandles.delete(h);
            sync();
          });
          if (id !== undefined && h.disconnect) {
            handleCleanups.push(() => {
              try {
                h.disconnect?.(id);
              } catch {
                /* Handle already disposed. */
              }
            });
          }
          sync();
        }),
      );
      this.life.own(() => {
        for (const fn of handleCleanups.splice(0)) fn();
        this.recordingHandles.clear();
      });
    }
    this.life.signal(this.theme, this.theme.connect('notify::scale-factor', sync));
    this.life.signal(Main.overview, Main.overview.connect('showing', sync));
    this.life.signal(
      Main.overview,
      Main.overview.connect('hidden', () => {
        sync();
        // The panel clock remains mapped in the overview and may already have the pointer.
        this.bar.host.sync_hover();
        if (this.hovered) this.onHover();
      }),
    );
    for (const key of ['enable-animations', 'reduced-motion'] as const) {
      const st = St.Settings.get();
      if (key === 'reduced-motion' && !St.ReducedMotion) continue;
      this.life.signal(
        st,
        st.connect(`notify::${key}`, () => this.render()),
      );
    }
    this.life.signal(
      this.settings,
      this.settings.connect('changed', (_s, key) => this.configure(key)),
    );
    const hover = () => this.onHover();
    this.actor.connect('notify::hover', hover);
    this.bar.mount(sync, hover, () => this.scheduleAlign());
    for (const area of [this.bar.host, this.navigation.actor])
      area.connect('scroll-event', (_a, event) =>
        this.hidden || this.hud ? Clutter.EVENT_PROPAGATE : this.navigation.scroll(this.tab, event),
      );
    // A modal editing grab changes the capture root from the stage to the drawer.
    // Listen on both, dispatching only from the current root.
    const handle = (e: Clutter.Event) => {
      if (!this.tab || this.hidden) return Clutter.EVENT_PROPAGATE;
      const type = e.type();
      if (type === Clutter.EventType.KEY_PRESS && e.get_key_symbol() === Clutter.KEY_Escape) {
        if (this.tab === 'tasks' && this.tasks.escape()) return Clutter.EVENT_STOP;
        if (this.tab === 'hub' && this.dashboard.escape()) return Clutter.EVENT_STOP;
        this.close();
        return Clutter.EVENT_STOP;
      }
      if (type === Clutter.EventType.KEY_PRESS && this.tab === 'ask' && this.grab && this.ask.key(e))
        return Clutter.EVENT_STOP;
      if (type === Clutter.EventType.KEY_PRESS) {
        const key = e.get_key_symbol();
        const mods = e.get_state();
        const ctrl = !!(mods & Clutter.ModifierType.CONTROL_MASK);
        const shift = !!(mods & Clutter.ModifierType.SHIFT_MASK);
        const otherMod = !!(mods & (Clutter.ModifierType.MOD1_MASK | Clutter.ModifierType.SUPER_MASK));
        if (ctrl && !otherMod) {
          const digitIdx = [Clutter.KEY_1, Clutter.KEY_2, Clutter.KEY_3, Clutter.KEY_4, Clutter.KEY_5].indexOf(
            key,
          );
          if (digitIdx !== -1) {
            const target = (['expanded', 'hub', 'tasks', 'shelf', 'ask'] as const)[digitIdx];
            this.open(target, true, true);
            return Clutter.EVENT_STOP;
          }
          if (!this.grab && (key === Clutter.KEY_Tab || key === Clutter.KEY_ISO_Left_Tab)) {
            this.navigation.step(this.tab, shift || key === Clutter.KEY_ISO_Left_Tab ? -1 : 1);
            return Clutter.EVENT_STOP;
          }
        }
      }
      if (
        type === Clutter.EventType.KEY_PRESS &&
        (this.hovered || (global.stage.key_focus && this.actor.contains(global.stage.key_focus))) &&
        !this.grab &&
        !(global.stage.key_focus instanceof Clutter.Text) &&
        !(global.stage.key_focus && this.body.contains(global.stage.key_focus))
      ) {
        const key = e.get_key_symbol();
        if (key === Clutter.KEY_Left || key === Clutter.KEY_Right) {
          this.navigation.step(this.tab, key === Clutter.KEY_Left ? -1 : 1);
          return Clutter.EVENT_STOP;
        }
      }
      if (type === Clutter.EventType.MOTION) {
        const [x, y] = e.get_coords();
        const ts = e.get_time();
        if (Math.hypot(x - this.lastMotionX, y - this.lastMotionY) < 6 && ts - this.lastMotionTime < 45)
          return Clutter.EVENT_PROPAGATE;
        this.lastMotionX = x;
        this.lastMotionY = y;
        this.lastMotionTime = ts;
        this.syncHover(x, y);
      } else if (type === Clutter.EventType.BUTTON_RELEASE) {
        const [x, y] = e.get_coords();
        this.syncHover(x, y);
      } else if (type === Clutter.EventType.LEAVE) {
        this.syncHover();
      }
      if (type === Clutter.EventType.BUTTON_PRESS && this.tab !== 'shelf') {
        const [x, y] = e.get_coords();
        if (!this.contains(x, y)) this.close();
      }
      return Clutter.EVENT_PROPAGATE;
    };
    this.actor.connect('captured-event', (_actor, e) => (this.grab ? handle(e) : Clutter.EVENT_PROPAGATE));
    this.life.signal(
      global.stage,
      global.stage.connect('captured-event', (_stage, e) =>
        this.grab ? Clutter.EVENT_PROPAGATE : handle(e),
      ),
    );
    const dnd = (
      global.backend as typeof global.backend & {
        get_dnd?(): {
          connect(signal: string, callback: (...args: unknown[]) => void): number;
          disconnect(id: number): void;
        } | null;
      }
    )?.get_dnd?.();
    if (dnd) {
      this.life.signal(
        dnd,
        dnd.connect('dnd-leave', () => {
          this.life.cancel('dnd-open');
          this.bar.setDropHover(false);
        }),
      );
      this.life.signal(
        dnd,
        dnd.connect('dnd-position-change', (_dnd, x, y) => {
          if (
            this.hidden ||
            this.locked ||
            this.debug !== 'live' ||
            !this.shelfEnabled ||
            this.tab === 'shelf' ||
            typeof x !== 'number' ||
            typeof y !== 'number' ||
            y > Main.layoutManager.panelBox.height + 40 * this.theme.scale_factor ||
            !this.bar.host.mapped
          ) {
            this.life.cancel('dnd-open');
            this.bar.setDropHover(false);
            return;
          }
          const [left, top] = this.bar.host.get_transformed_position();
          const [width, height] = this.bar.host.get_transformed_size();
          const pad = 18 * this.theme.scale_factor;
          const overPill = x >= left - pad && x <= left + width + pad && y >= top && y <= top + height + pad;
          if (!overPill) {
            this.life.cancel('dnd-open');
            this.bar.setDropHover(false);
            return;
          }
          this.bar.setDropHover(true);
          if (!this.life.has('dnd-open')) {
            this.life.after('dnd-open', 180, () => {
              this.bar.setDropHover(false);
              if (!this.hidden && this.shelfEnabled && this.tab !== 'shelf') this.open('shelf', true);
            });
          }
        }),
      );
    }
    this.configure('debug-state');
    this.power.start();
    this.planner.start();
    this.services.updateWeather();
    this.services.updateCalendar();
    this.watchReleases();
  }

  private watchReleases() {
    this.services.watchReleases((version) => {
      const title = 'Mirai ' + version;
      if (
        !this.flash({
          kind: 'notification',
          icon: 'software-update-available-symbolic',
          title,
          detail: 'Update available',
          action: this.preferences,
        })
      )
        Main.notify(title, 'An update is available under Mirai Preferences.');
    });
  }

  private onHover() {
    this.syncHover();
  }

  private contains(x: number, y: number) {
    for (const box of [this.bar.host, this.actor]) {
      if (!box.mapped || !box.visible) continue;
      const [left, top] = box.get_transformed_position();
      const [width, height] = box.get_transformed_size();
      if (width > 0 && height > 0 && x >= left && x <= left + width && y >= top && y <= top + height)
        return true;
    }
    return false;
  }

  private pointerInside() {
    const [x, y, mods] = global.get_pointer();
    if (this.tab && (mods & Clutter.ModifierType.BUTTON1_MASK)) return true;
    return this.contains(x, y);
  }

  private syncHover(x?: number, y?: number) {
    if (
      x === undefined ||
      y === undefined ||
      (this.tab && y <= Main.layoutManager.panelBox.height + 64 * this.theme.scale_factor)
    )
      this.navigation.syncHover();
    if (this.hidden || this.debug !== 'live' || this.pinned || this.hud) {
      this.life.cancel('hover');
      return;
    }
    const inside = x !== undefined && y !== undefined ? this.contains(x, y) : this.pointerInside();
    if (this.tab) {
      if (inside) {
        this.life.cancel('hover');
      } else if (!this.life.has('hover')) {
        this.life.after('hover', 300, () => {
          if (!this.pinned && !this.pointerInside()) this.close();
        });
      }
      return;
    }
    this.life.cancel('hover');
    if (inside && (this.actor.hover || this.bar.host.hover) && this.settings.get_boolean('hover-expand')) {
      this.life.after('hover', this.settings.get_int('hover-delay'), () => {
        if (!this.tab && (this.actor.hover || this.bar.host.hover) && this.pointerInside())
          this.open(undefined, false);
      });
    }
  }

  private get hovered() {
    return this.pointerInside();
  }

  private dismissMeeting() {
    const m = this.currentMeeting();
    if (!m) return;
    this.dismissedMeetingKey = m.event.title + '|' + m.event.start;
    this.render();
  }

  private syncNativeCalendar() {
    const want =
      this.settings.get_boolean('enable-tasks') && this.settings.get_boolean('enable-native-calendar');
    if (!want) {
      if (this.nativeCalLife) {
        this.nativeCalLife.close();
        this.nativeCalLife = undefined;
        this.services.setNativeEvents([]);
      }
      return;
    }
    if (this.nativeCalLife) return;
    try {
      const dateMenu = Main.panel.statusArea.dateMenu as
        | (typeof Main.panel.statusArea.dateMenu & {
            _eventSource?: {
              hasCalendars?: boolean;
              requestRange?(begin: Date, end: Date): void;
              getEvents?(begin: Date, end: Date): {id?: string; date: Date; end: Date; summary: string}[];
              connect(signal: string, cb: () => void): number;
              disconnect(id: number): void;
            };
          })
        | undefined;
      const source = dateMenu?._eventSource;
      if (!source || typeof source.getEvents !== 'function') return;
      const watch = (this.nativeCalLife = new Lifetime());
      const meetRe =
        /https:\/\/(?:meet\.google\.com|(?:[a-z0-9-]+\.)?zoom\.us|teams\.(?:microsoft|live)\.com|(?:[a-z0-9-]+\.)?webex\.com|meet\.jit\.si|discord\.gg)\/[^\s<>()"]+/i;
      const pull = () => {
        const begin = new Date(Date.now() - 7 * 86400000);
        const end = new Date(Date.now() + 90 * 86400000);
        try {
          const raw = source.getEvents?.(begin, end) ?? [];
          const mapped: CalendarEvent[] = raw
            .filter((ev) => ev?.date && ev?.end && ev?.summary)
            .map((ev) => {
              const startMs = +ev.date;
              const endMs = +ev.end;
              const allDay =
                endMs - startMs >= 23 * 3600000 &&
                ev.date.getHours() === 0 &&
                ev.date.getMinutes() === 0;
              const link = meetRe.exec(ev.summary)?.[0]?.replace(/[.,;!?]+$/, '');
              return {
                title: ev.summary.slice(0, 220),
                start: startMs,
                end: endMs,
                allDay,
                color: 0,
                calendar: 'GNOME Calendar',
                ...(link ? {link} : {}),
              };
            });
          this.services.setNativeEvents(mapped);
        } catch {
          /* ignore transient EDS errors */
        }
      };
      watch.signal(source, source.connect('changed', pull));
      const begin = new Date(Date.now() - 7 * 86400000);
      const end = new Date(Date.now() + 90 * 86400000);
      if (source.hasCalendars) source.requestRange?.(begin, end);
      pull();
    } catch {
      /* CalendarServer unavailable */
    }
  }

  private syncActiveMonitorWatch() {
    const active = this.settings.get_string('monitor-mode') === 'active';
    if (!active) {
      this.activeMonitorLife?.close();
      this.activeMonitorLife = undefined;
      return;
    }
    if (this.activeMonitorLife) return;
    const watch = (this.activeMonitorLife = new Lifetime());
    const trigger = () => this.life.after('monitor', 150, () => this.syncVisibility());
    watch.signal(global.display, global.display.connect('notify::focus-window', trigger));
    watch.signal(global.display, global.display.connect('window-entered-monitor', trigger));
  }

  private syncPrivacyIndicator(manual: boolean) {
    if (!manual) {
      if (this.privacyIndicator) {
        this.privacyIndicator.destroy();
        this.privacyIndicator = undefined;
      }
      return;
    }
    if (this.privacyIndicator) return;
    const rightBox = (Main.panel as typeof Main.panel & {_rightBox?: St.BoxLayout})._rightBox;
    if (!rightBox) return;
    const btn = iconButton(
      'Exit privacy mode',
      'view-conceal-symbolic',
      () => this.settings.set_boolean('privacy-mode', false),
      'mirai-privacy-indicator',
    );
    rightBox.insert_child_at_index(btn, 0);
    this.privacyIndicator = btn;
  }

  private targetMonitor() {
    const layout = Main.layoutManager;
    if (this.settings.get_string('monitor-mode') === 'active') {
      const idx = global.display.get_current_monitor?.();
      if (typeof idx === 'number' && layout.monitors[idx]) return layout.monitors[idx];
    }
    return layout.primaryMonitor;
  }

  private configure(key: string) {
    const enabled = (name: string) => this.settings.get_boolean('enable-' + name);
    this.shelfEnabled = enabled('shelf');
    this.planner.configure(key);
    if (key === 'update-alerts') this.watchReleases();
    if (key === 'enable-visualizer') this.spectrum.reset();
    if (['enable-calendar', 'enable-native-calendar', 'enable-tasks', 'credential-revision'].includes(key)) {
      this.services.updateCalendar();
      this.syncNativeCalendar();
    }
    if (
      ['widget-left', 'widget-right', 'enable-weather', 'enable-widgets', 'latitude', 'longitude'].includes(
        key,
      )
    )
      this.services.updateWeather();
    if (key === 'enable-lyrics') this.services.updateMedia(this.media);
    if (this.currentReminder && !this.relevant(this.currentReminder)) this.clearHud();
    if (key === 'daily-log' && this.settings.get_string('status-ring') === 'water') {
      this.render();
      return;
    }
    if (key === 'tasks' || key === 'daily-log' || key === 'note' || key === 'notes' || key === 'rates-cache')
      return;
    if (key === 'gemini-provider' || key === 'credential-revision') this.ask.cancel();
    if (key === 'media-app-volume') this.card.refreshVolumeTarget();
    const toggleTab = (target: Destination) => {
      if (this.hidden || this.locked) return;
      const page = pageFor(target);
      if (this.tab === page && (page !== 'hub' || target === 'hub')) this.close();
      else this.open(target, true, true);
    };
    this.binding('mirai-ask', enabled('ask'), () => {
      if (!this.hidden && !this.locked) this.open('ask', true, true);
    });
    this.binding('mirai-ocr', enabled('ocr'), () => this.startOcr());
    this.binding('mirai-toggle', true, () => {
      if (this.hidden || this.locked) return;
      if (this.tab) this.close();
      else this.open(undefined, true, true);
    });
    this.binding('mirai-privacy', true, () => {
      this.settings.set_boolean('privacy-mode', !this.settings.get_boolean('privacy-mode'));
    });
    this.binding('mirai-clipboard', enabled('shelf') && enabled('clipboard'), () => {
      if (this.hidden || this.locked) return;
      if (this.tab === 'shelf' && this.shelf.inHistory) this.close();
      else {
        this.shelf.openHistory();
        this.open('shelf');
      }
    });
    this.binding('mirai-shelf', enabled('shelf'), () => toggleTab('shelf'));
    this.binding('mirai-media', enabled('media'), () => toggleTab('expanded'));
    this.binding('mirai-hub', this.available('hub'), () => toggleTab('hub'));
    this.binding('mirai-calendar', enabled('tasks'), () => toggleTab('tasks'));
    this.binding('mirai-focus', enabled('timer'), () => toggleTab('timer'));
    this.binding('mirai-notes', enabled('today'), () => {
      if (this.hidden || this.locked) return;
      this.open('hub', true, true);
      this.dashboard.note();
    });
    this.syncActiveMonitorWatch();
    this.syncNativeCalendar();
    if (!enabled('ocr')) this.ocr.cancel();
    if (!enabled('ask')) this.ask.reset();
    this.shelf.configure();
    this.pomodoro.configure(key);
    if (!enabled('timer')) this.focus = '';
    if (enabled('media') && !this.player) {
      this.player = new MprisController((data) => {
        const count = this.player?.count ?? 0;
        const lyric = this.services.updateMedia(data);
        const trackChanged = this.media?.track !== data?.track;
        if (trackChanged) this.spectrum.reset();
        const metaChanged =
          count !== this.playerCount ||
          this.media?.title !== data?.title ||
          this.media?.artist !== data?.artist ||
          this.media?.art !== data?.art ||
          trackChanged;
        this.playerCount = count;
        this.media = data;
        if (this.debug !== 'live') return;
        if (metaChanged || !data) this.render();
        else {
          if (this.card.actor.visible) {
            if (lyric) {
              this.card.lyrics(
                this.services.lyrics,
                this.player?.source ?? '',
                this.playerCount,
                this.settings.get_boolean('split-lyrics'),
                this.settings.get_boolean('enable-lyrics'),
              );
            }
            this.card.update(data);
            this.card.updateKaraoke(this.services.lyricPosition, data.length);
          } else if (lyric && this.last === 'media' && this.settings.get_boolean('compact-lyrics')) {
            const line = this.services.lyrics.lines[this.services.lyrics.index]?.text ?? '';
            if (Boolean(line) !== this.bar.hasLyric) {
              this.render();
              return;
            }
            const expandLyrics = this.settings.get_string('compact-lyrics-mode') === 'expand';
            this.bar.lyric(line, !this.saving, expandLyrics);
            this.relayout();
          }
          const wavesLive = this.card.waves.visible && !this.hidden && !this.saving && motionAllowed();
          this.spectrum.setActive(
            needsAudioSpectrum({
              playing: data.playing,
              enabled: this.settings.get_boolean('enable-visualizer'),
              hidden: this.hidden,
              saving: this.saving,
              motion: motionAllowed(),
              debug: this.debug,
              wavesVisible: this.card.waves.visible,
              transientHud: !!this.hud && !this.tab,
              compactLyricsVisible: this.bar.hasLyric,
              ringVisible: this.settings.get_string('status-ring') !== 'off',
            }),
          );
          this.card.animate(data.playing, wavesLive);
        }
      });
      this.player.start();
    } else if (!enabled('media')) {
      this.player?.stop();
      this.player = this.media = undefined;
      this.services.updateMedia();
    }
    if (enabled('hud') && !this.system) {
      this.system = new SystemController(
        (h) => this.showSystem(h),
        () => {
          if (this.hud?.activate) this.clearHud();
        },
        () => this.settings.get_string('muted-apps'),
        () => this.settings.get_boolean('notify-interactive'),
      );
      this.system.start();
    } else if (!enabled('hud') && this.system) {
      this.system?.stop();
      this.system = undefined;
      if (!this.hud?.action) this.clearHud();
    }
    if (key === 'debug-state') {
      this.system?.releaseBanner();
      this.debug = normalizeState(this.settings.get_string(key));
      this.life.cancel('hover');
      this.life.cancel('hud');
      this.hud = undefined;
      this.hudQueue = [];
      this.currentReminder = undefined;
      this.tab = null;
      this.pinned = false;
    }
    if (this.tab && !this.available(this.tab)) {
      this.edit();
      this.tasks.leave();
    }
    if (this.tab && key !== 'debug-state') {
      if (this.tab === 'tasks' && this.available('tasks')) this.tasks.draw();
      if (this.tab === 'hub') this.dashboard.draw();
    }
    this.syncVisibility();
  }

  private syncVisibility() {
    // Leave room for actionable, critical or otherwise native banners.
    const nativeBanner = Main.messageTray.visible && !this.hud?.activate;
    const screenshot = (
      Main as typeof Main & {
        screenshotUI?: {visible?: boolean; screencast_in_progress?: boolean};
      }
    ).screenshotUI;
    const statusArea = Main.panel.statusArea as Record<string, {visible?: boolean} | undefined>;
    const screenshotVisible = Boolean(screenshot?.visible);
    const recordingActive = Boolean(
      screenshot?.screencast_in_progress ||
        statusArea.screenRecording?.visible ||
        this.recordingHandles.size > 0,
    );
    const sharingActive = Boolean(statusArea.screenSharing?.visible);
    const monitor = this.targetMonitor();
    const reason = privacyHideReason({
      hideCapture: this.settings.get_boolean('privacy-hide-capture'),
      hideShare: this.settings.get_boolean('privacy-hide-share'),
      privacyMode: this.settings.get_boolean('privacy-mode'),
      screenshotVisible,
      recordingActive,
      sharingActive,
    });
    this.syncPrivacyIndicator(reason === 'manual');
    const inFullscreen = !!monitor?.inFullscreen;
    const hide =
      nativeBanner ||
      this.bar.menu.isOpen ||
      !monitor ||
      Main.overview.visible ||
      reason !== 'none' ||
      (this.settings.get_boolean('hide-fullscreen') && inFullscreen);
    const needsOverlay =
      !hide && !!monitor && (inFullscreen || monitor !== Main.layoutManager.primaryMonitor);
    this.bar.setFullscreen(needsOverlay, monitor, inFullscreen);
    if (hide !== this.hidden) {
      this.anchor = undefined;
      this.layoutKey = '';
      this.hidden = hide;
      this.edit();
      this.actor.remove_all_transitions();
      this.actor.hide();
      this.actor.reactive = false;
      if (hide) {
        this.dashboard.stopMirror();
        if (reason === 'manual') {
          this.ask.cancel();
          this.ocr.cancel();
        }
        this.life.cancel('hover');
        this.bar.hide();
        this.system?.releaseBanner();
        this.hud = undefined;
        this.hudQueue = [];
        this.currentReminder = undefined;
        if (!nativeBanner || !this.pinned) {
          this.tab = null;
          this.pinned = false;
        }
      }
    }
    this.render();
    if (!hide) this.presentReminder();
  }

  private open(target?: Destination, pin = true, viaKeyboard = false) {
    this.life.cancel('hover');
    this.life.cancel('focus-tab');
    this.pinned = pin;
    this.life.cancel('hud');
    this.hud = undefined;
    this.currentReminder = undefined;
    this.debug = 'live';
    const preferred = this.settings.get_string('hover-page');
    const fallback =
      isPage(preferred) && this.available(preferred)
        ? preferred
        : (this.navigation.order.find((id) => this.available(id)) ?? 'hub');
    this.tab = target ? pageFor(target) : fallback;
    if (this.tab === 'hub') {
      this.edit();
      if (target && !isPage(target)) this.dashboard.show(target);
      else if (!target || this.dashboard.expanded) this.dashboard.draw();
      else this.dashboard.show(undefined);
    }
    if (this.tab === 'shelf') this.pinned = true;
    this.render();
    if (pin && this.tab === 'ask' && this.available('ask')) this.edit(this.ask.input);
    else if (viaKeyboard && this.tab && this.tab !== 'ask' && this.tab !== 'shelf') {
      const btn = this.navigation.buttons.get(this.tab);
      if (btn)
        this.life.after('focus-tab', 35, () => {
          if (btn.mapped && this.tab) btn.grab_key_focus();
        });
    }
    if (!this.pinned) {
      this.syncHover();
    }
  }

  private close() {
    this.dashboard.stopMirror();
    this.life.cancel('hover');
    this.debug = 'live';
    this.pinned = false;
    this.tab = null;
    this.bar.syncHover();
    this.render();
    this.presentReminder();
  }

  private flash(h: Hud) {
    if (this.hidden || this.debug !== 'live' || this.tab || this.life.closed || this.locked) return false;
    if (this.hud?.activate || this.hud?.action) {
      if (h.kind === 'notification' && !h.activate && !this.hud.activate) {
        const key = h.title + '\0' + h.detail;
        if (this.hudQueue.length < 6 && !this.hudQueue.some((q) => q.title + '\0' + q.detail === key))
          this.hudQueue.push(h);
      }
      return false;
    }
    this.life.cancel('hover');
    this.life.cancel('hud');
    this.hud = h;
    this.render();
    if (!h.activate)
      this.life.after(
        'hud',
        h.action ? 6000 : h.kind === 'notification' ? 3500 : this.settings.get_int('hud-duration'),
        () => this.clearHud(),
      );
    return true;
  }

  private clearHud() {
    this.life.cancel('hud');
    this.hud = undefined;
    this.currentReminder = undefined;
    if (!this.life.closed) {
      this.render();
      if (!this.tab && !this.hidden && !this.hud && this.hudQueue.length) {
        const next = this.hudQueue.shift()!;
        if (this.flash(next)) return;
      }
      this.presentReminder();
    }
  }

  private ms(duration: number) {
    if (!motionAllowed()) return 0;
    return Math.round((duration / this.settings.get_double('animation-speed')) * (this.saving ? 0.6 : 1));
  }

  private currentMeeting() {
    if (
      this.debug !== 'live' ||
      !this.settings.get_boolean('enable-tasks') ||
      !this.settings.get_boolean('enable-meeting-chip') ||
      (!this.settings.get_boolean('enable-calendar') && !this.settings.get_boolean('enable-native-calendar'))
    )
      return undefined;
    const found = activeMeeting(this.planner.events, Date.now(), this.settings.get_int('calendar-lead'));
    if (!found) return undefined;
    const key = found.event.title + '|' + found.event.start;
    if (key === this.dismissedMeetingKey) return undefined;
    if (this.media?.playing && !found.live && found.minutesLeft > 5) return undefined;
    return found;
  }

  private relayout() {
    if (this.life.closed || this.hidden) return;
    const meeting = this.currentMeeting();
    const state = view({
      debug: this.debug,
      tab: this.tab,
      hud: this.hud?.kind ?? null,
      media: !!this.media,
      focus: !!this.focus,
      meeting: !!meeting,
    });
    const tray = state === 'shelf' && this.settings.get_boolean('enable-shelf');
    this.layout(state, false, tray);
  }

  private render() {
    if (this.hidden) {
      this.player?.setTracking(false);
      this.spectrum.setActive(false);
      this.shelf.place(false, 0, 0, 0);
      this.card.animate(false, false);
      return;
    }
    const meeting = this.currentMeeting();
    const state = view({
      debug: this.debug,
      tab: this.tab,
      hud: this.hud?.kind ?? null,
      media: !!this.media,
      focus: !!this.focus,
      meeting: !!meeting,
    });
    const hasSyncedLyrics = this.services.lyrics.lines.length > 0;
    this.player?.setTracking(
      needsMediaClock({
        hidden: this.hidden,
        debug: this.debug,
        state,
        mediaEnabled: this.available('expanded'),
        compactLyrics: this.settings.get_boolean('compact-lyrics'),
        lyricsEnabled: this.settings.get_boolean('enable-lyrics'),
        hasLyrics: hasSyncedLyrics,
      }),
      hasSyncedLyrics,
    );
    const changed = this.last !== state;
    if (changed) {
      if (this.last === 'ask') this.ask.cancel();
      if (this.last === 'hub') this.dashboard.stopMirror();
      this.edit();
      this.tasks.leave();
    }
    this.last = state;
    const expanded = isPage(state);
    const media = this.debug === 'media' || this.debug === 'expanded' ? this.demo : this.media;
    const hud = preview(this.debug) ?? this.hud;
    this.panel.visible = expanded;
    const active = expanded && (this.available(state) || this.debug === 'expanded');
    this.shelf.actor.visible = active && state === 'shelf';
    this.ask.actor.visible = active && state === 'ask';
    this.navigation.select(state);
    this.tasks.actor.visible = active && state === 'tasks';
    this.dashboard.actor.visible = active && state === 'hub';
    if (changed && expanded) {
      this.body.vadjustment.value = 0;
      if (this.tasks.actor.visible) this.tasks.draw();
    }
    this.disabled.visible = expanded && !active;
    if (expanded && !active) this.disabledTitle.text = pages[state].name + ' is off';
    this.empty.visible = active && state === 'expanded' && !media;
    if (this.emptySetupBtn)
      this.emptySetupBtn.visible = !this.settings.get_boolean('onboarding-complete');
    this.card.actor.visible = active && state === 'expanded' && !!media;
    this.artwork.update(media?.art ?? '');
    const mediaArt = normalizeMediaArt(this.settings.get_string('media-art'));
    this.bar.setBanner(mediaArt === 'album' ? '' : this.path + '/art-' + mediaArt + '.png');
    const appearance = normalizeAppearance(this.settings.get_string('appearance'));
    const light = isLightAppearance(appearance);
    const frosted = isFrostedAppearance(appearance) && !this.saving;
    const lyrics = this.services.lyrics;
    const compactLine =
      state === 'media' && this.debug === 'live' && this.settings.get_boolean('compact-lyrics')
        ? (lyrics.lines[lyrics.index]?.text ?? '')
        : '';
    const expandLyrics = this.settings.get_string('compact-lyrics-mode') === 'expand';
    this.bar.lyric(compactLine, !this.saving, expandLyrics);
    const ringMode = this.settings.get_string('status-ring');
    const ring =
      ringMode === 'water' && this.settings.get_boolean('enable-water')
        ? this.planner.getDaily().water / this.settings.get_int('water-goal')
        : ringMode === 'battery' && this.power.power && this.settings.get_boolean('enable-widgets')
          ? this.power.power.percent / 100
          : undefined;
    this.bar.configure(this.settings.get_boolean('show-clock'), appearance, frosted);
    this.bar.setActivity(
      !!media,
      state === 'focus' ? this.focus : '',
      this.available('expanded'),
      this.available('shelf'),
      hud,
      ring,
      ringMode === 'water' ? 'water' : 'widgets',
      meeting,
    );
    if (media && this.card.actor.visible) {
      const split = this.settings.get_boolean('split-lyrics');
      const lyricsEnabled = this.settings.get_boolean('enable-lyrics');
      if (media === this.demo) this.card.lyrics({lines: [], index: -1, status: ''}, '', 0, split, lyricsEnabled);
      else {
        this.card.lyrics(lyrics, this.player?.source ?? '', this.playerCount, split, lyricsEnabled);
        this.card.updateKaraoke(this.services.lyricPosition, media.length);
      }
      this.card.setPlayerInfo(this.player?.source ?? '', this.player?.identity ?? '');
      this.card.update(media);
    }
    const wavesLive = this.card.waves.visible && !this.saving && motionAllowed();
    this.spectrum.setActive(
      needsAudioSpectrum({
        playing: !!media?.playing,
        enabled: this.settings.get_boolean('enable-visualizer'),
        hidden: this.hidden,
        saving: this.saving,
        motion: motionAllowed(),
        debug: this.debug,
        wavesVisible: this.card.waves.visible,
        transientHud: !!this.hud && !this.tab,
        compactLyricsVisible: !!compactLine,
        ringVisible: ring !== undefined,
      }),
    );
    this.card.animate(!!media?.playing, wavesLive);
    const tray = state === 'shelf' && this.settings.get_boolean('enable-shelf');
    const glass = expanded && frosted;
    const colors = paint(this.artwork.tint, glass, appearance);
    const background =
      'background-gradient-start: ' + colors.top + '; background-gradient-end: ' + colors.bottom + ';';
    if (this.content.style !== background) this.content.style = background;
    const tone = light ? 'light' : appearance === 'sky-deep' ? 'sky-deep' : 'dark';
    const actorClass =
      tone === 'light'
        ? 'mirai-notch mirai-light'
        : tone === 'sky-deep'
          ? 'mirai-notch mirai-sky-deep'
          : 'mirai-notch';
    if (this.actor.style_class !== actorClass) this.actor.style_class = actorClass;
    this.navigation.setTheme(tone);
    const joined = tray && this.shelf.joined;
    const surfaceClass = joined
      ? 'mirai-surface mirai-shelf mirai-joined'
      : tray
        ? 'mirai-surface mirai-shelf'
        : 'mirai-surface';
    if (this.content.style_class !== surfaceClass) this.content.style_class = surfaceClass;
    this.shelf.setSurface(colors.bottom, glass && tray, tone);
    setFrost(this.frost, glass, joined, light);
    this.layout(state, changed, tray);
  }

  private syncShelfJoin(joined: boolean) {
    if (this.life.closed) return;
    const tray = this.last === 'shelf' && this.settings.get_boolean('enable-shelf');
    const active = tray && joined;
    const surfaceClass = active
      ? 'mirai-surface mirai-shelf mirai-joined'
      : tray
        ? 'mirai-surface mirai-shelf'
        : 'mirai-surface';
    if (this.content.style_class !== surfaceClass) this.content.style_class = surfaceClass;
    const appearance = normalizeAppearance(this.settings.get_string('appearance'));
    const frosted = isFrostedAppearance(appearance) && !this.saving;
    setFrost(this.frost, isPage(this.last ?? 'idle') && frosted, active, isLightAppearance(appearance));
  }

  private layout(state: View, changed: boolean, tray: boolean) {
    const monitor = this.targetMonitor();
    if (!monitor) return;
    const factor = this.theme.scale_factor;
    const scale = this.settings.get_double('notch-scale');
    const minimum = this.settings.get_int('notch-width');
    const clock = this.bar.date.get_preferred_width(-1)[1];
    const expandLyrics = this.settings.get_string('compact-lyrics-mode') === 'expand';
    const maxLyricSide = compactLyricMaxSide(monitor.width, clock, factor, expandLyrics);
    const side =
      state === 'focus'
        ? 62
        : state === 'media'
          ? this.bar.lyricWidth(factor, maxLyricSide)
          : state === 'notification' || state === 'meeting'
            ? 170
            : this.bar.hasHud
              ? 116
              : 44;
    const target = this.panel.visible ? drawerWidth : minimum;
    const requested = notchWidth(Math.max(minimum, target) * factor, clock, side * factor, scale);
    const bounds = geometry(monitor.x, monitor.width, requested, scale);
    const width = bounds.width;
    // Keep the expansion centred on the clock when another extension shares panelCenter.
    // Preserve exact sub-pixel coordinates so fractional scaling (e.g. 1.25x) never shifts by 1px.
    const x =
      this.anchor === undefined || monitor.inFullscreen
        ? bounds.x
        : this.anchor - (width * scale) / 2;
    const barBottom = this.bar.host.mapped
      ? this.bar.host.get_transformed_position()[1] + this.bar.host.get_transformed_size()[1]
      : 0;
    const y = Math.max(barBottom, monitor.y + Main.layoutManager.panelBox.height);
    this.content.width = width;
    this.actor.set_scale(scale, scale);
    const duration = this.actor.width > 0 && motionAllowed() ? this.ms(changed ? 240 : 210) : 0;
    if (this.panel.visible && !this.actor.visible && this.bar.host.mapped) {
      const [left] = this.bar.host.get_transformed_position();
      const [span] = this.bar.host.get_transformed_size();
      this.actor.set_position(left + (span - this.actor.width * scale) / 2, y);
    }
    this.bar.size(
      width * scale,
      factor,
      duration,
      !this.panel.visible,
      this.settings.get_int('corner-radius'),
    );
    if (!this.panel.visible) {
      // A collapsed notch has no surface, paint or input region below the panel.
      this.layoutKey = '';
      this.edit();
      this.actor.remove_all_transitions();
      this.body.remove_all_transitions();
      this.body.opacity = 255;
      this.body.translation_y = 0;
      this.actor.hide();
      this.actor.reactive = false;
      this.actor.set_position(x, y);
      this.actor.set_size(width, 0);
      this.shelf.place(false, 0, 0, 0);
      return;
    }
    this.actor.reactive = true;
    // Resolve the theme on the mapped subtree. A blur effect cannot allocate a zero-height texture.
    if (!this.actor.visible) this.actor.height = this.frost.visible ? 18 * factor : 1;
    this.actor.show();
    const budget = drawerBudget(monitor.height, Main.layoutManager.panelBox.height, factor, scale, tray);
    // Measure chrome at the current font size instead of assuming a fixed header.
    const innerWidth = width - 32 * factor;
    const overhead =
      this.content.get_preferred_height(width)[1] -
      this.viewport.get_preferred_height(innerWidth)[1];
    const maxHeight = Math.max(1, Math.floor((budget - overhead) / factor));
    const limit = 'max-height: ' + maxHeight + 'px;';
    if (this.viewport.style !== limit) this.viewport.style = limit;
    const bodyHeight = Math.ceil(this.body.get_preferred_height(innerWidth)[1]);
    const overflow = bodyHeight > budget - overhead;
    this.viewport.vscrollbar_policy = overflow ? St.PolicyType.AUTOMATIC : St.PolicyType.NEVER;
    const naturalHeight = overflow ? budget : Math.ceil(this.content.get_preferred_height(width)[1]);
    const height = Math.min(budget, naturalHeight);
    const nextLayout = [x.toFixed(2), y.toFixed(2), width, height].join('|');
    if (changed || nextLayout !== this.layoutKey) {
      this.layoutKey = nextLayout;
      this.actor.ease({
        x,
        y,
        width,
        height,
        duration,
        mode: Clutter.AnimationMode.EASE_OUT_QUINT,
        onComplete: () => {
          this.scheduleAlign();
          if (this.tab && !this.pinned) this.syncHover();
        },
      });
    }
    if (changed) {
      this.body.remove_all_transitions();
      this.body.opacity = duration ? 0 : 255;
      this.body.translation_y = duration ? 6 : 0;
      this.body.ease({
        opacity: 255,
        duration: Math.round(duration * 0.85),
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
      });
      this.body.ease({
        translationY: 0,
        duration,
        mode: Clutter.AnimationMode.EASE_OUT_QUINT,
      });
    }
    this.shelf.place(
      state === 'shelf',
      Math.round(x),
      Math.floor(y + height * scale) - 1,
      Math.round((width * scale) / factor),
    );
  }

  private scheduleAlign() {
    this.life.after('align', 16, () => this.align());
  }

  // The actual panel slot can shift with work area changes, fractional scaling, or other panel items.
  private align() {
    if (this.life.closed || this.hidden || !this.bar.ready) return;
    if (
      this.actor.get_transition('width') ||
      this.actor.get_transition('height') ||
      this.actor.get_transition('x') ||
      this.actor.get_transition('y') ||
      this.bar.host.get_transition('width') ||
      this.bar.host.get_transition('x')
    ) {
      this.scheduleAlign();
      return;
    }
    const [left, top] = this.bar.host.get_transformed_position();
    const [span, barHeight] = this.bar.host.get_transformed_size();
    this.anchor = left + span / 2;
    const exactY = top + barHeight;
    if (!this.actor.visible) {
      this.actor.set_position(this.anchor - (this.actor.width * this.actor.scale_x) / 2, exactY);
      return;
    }
    const [width, height] = this.actor.get_transformed_size();
    const x = this.anchor - width / 2;
    if (Math.abs(this.actor.x - x) < 0.01 && Math.abs(this.actor.y - exactY) < 0.01) return;
    this.actor.set_position(x, exactY);
    const factor = this.theme.scale_factor;
    this.shelf.place(
      this.last === 'shelf',
      Math.round(x),
      Math.floor(exactY + height) - 1,
      Math.round(width / factor),
    );
  }

  destroy() {
    this.edit();
    this.activeMonitorLife?.close();
    this.activeMonitorLife = undefined;
    this.nativeCalLife?.close();
    this.nativeCalLife = undefined;
    this.syncPrivacyIndicator(false);
    this.life.close();
    for (const name of this.shortcuts) Main.wm.removeKeybinding(name);
    this.shortcuts.clear();
    this.ask.destroy();
    this.ocr.cancel();
    this.spectrum.destroy();
    this.system?.stop();
    this.player?.stop();
    this.power.stop();
    this.services.destroy();
    this.planner.destroy();
    this.tasks.destroy();
    this.dashboard.destroy();
    this.capture.destroy();
    this.pomodoro.destroy();
    this.navigation.life.close();
    this.actor.remove_all_transitions();
    this.body.remove_all_transitions();
    this.card.destroy();
    this.bar.destroy();
    this.shelf.destroy();
    this.actor.destroy();
  }
}
