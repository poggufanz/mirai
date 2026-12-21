import Cairo from 'gi://cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';

type CairoSurface = {getWidth(): number; getHeight(): number};
type CairoGradient = {addColorStopRGBA(offset: number, r: number, g: number, b: number, a: number): void};
type GjsCairo = {
  ImageSurface: {createFromPNG(filename: string): CairoSurface};
  LinearGradient: new (x0: number, y0: number, x1: number, y1: number) => CairoGradient;
};
const cairoApi = Cairo as unknown as GjsCairo;
import St from 'gi://St';
import Pango from 'gi://Pango';
import {BarLevel} from 'resource:///org/gnome/shell/ui/barLevel.js';
import {clamp} from '../core/format';
import {barPaint, isLightAppearance, normalizeAppearance, type Appearance} from '../core/surface';
import type {Hud} from '../core/system';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import type {PopupMenu} from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Lifetime} from '../core/lifetime';
import {motionAllowed, pop, slideIn} from './compat';
import {action, button, center, icon, iconButton, label} from './widgets';
import type {MediaCard} from './media';
import type {Destination} from '../core/pages';

// Keep the original DateMenuButton, wall clock, message indicator, menu and keybindings.
// Its existing panel slot stays in the same position, including with other panel extensions.
export class DateBar {
  readonly date = Main.panel.statusArea.dateMenu!;
  readonly menu = this.date.menu as PopupMenu;
  readonly host = new St.Widget({
    name: 'mirai-date-bar',
    clip_to_allocation: true,
    layout_manager: new Clutter.BinLayout(),
    track_hover: true,
    reactive: true,
  });
  private row = new St.BoxLayout({x_expand: true, y_expand: true});
  private background = new St.DrawingArea({x_expand: true, y_expand: true});
  private life = new Lifetime();
  private left = button('Shelf', () => this.press(this.leftTab, false), 'mirai-side');
  private right = button('Media', () => this.press(this.rightTab, true), 'mirai-side');
  private utility = icon('folder-symbolic', 16);
  private music = icon('audio-x-generic-symbolic', 16);
  private time = label('', 'mirai-clock');
  private line = label('', 'mirai-panel-lyric');
  private lyricSpacer = new St.Widget({visible: false});
  private lyricClone = label('', 'mirai-panel-lyric');
  private lyricTrack = new St.BoxLayout({x_align: center, y_align: center});
  private lyricClip = new St.Widget({
    style_class: 'mirai-panel-lyric-clip',
    clip_to_allocation: true,
    layout_manager: new Clutter.BinLayout(),
    visible: false,
  });
  private lyricTimeline?: Clutter.Timeline;
  private lyricAnimate = true;
  private lyricExpand = false;
  private calendar = icon('x-office-calendar-symbolic', 15);
  private ring = new St.DrawingArea({x_align: center, y_align: center});
  private progress = 0;
  private appearance: Appearance = 'sky-solid';
  private frosted = false;
  private bannerPath = '';
  private banner?: CairoSurface;
  private mediaActive = false;
  private leftTab: Destination = 'shelf';
  private rightTab: Destination = 'expanded';
  private hud?: Hud;
  private hudBox = new St.BoxLayout({style_class: 'mirai-hud', y_align: center, x_align: center});
  private hudIcon = icon('audio-volume-high-symbolic');
  private hudTitle = label('', 'mirai-label');
  private hudReadout = new St.BoxLayout({style_class: 'mirai-hud', y_align: center, x_align: center});
  private hudDetail = label('', 'mirai-caption');
  private hudActions = new St.BoxLayout({style_class: 'mirai-row', y_align: center, visible: false});
  private meter = new BarLevel({y_align: center});
  private meetingBox = new St.BoxLayout({
    style_class: 'mirai-meeting-chip',
    y_align: center,
    x_align: center,
    visible: false,
  });
  private meetingIcon = icon('camera-web-symbolic', 14);
  private meetingTitle = label('', 'mirai-label');
  private meetingDismiss: St.Button;
  private meetingTime = label('', 'mirai-caption');
  private meetingLink = '';
  private meetingLive = false;
  private meetingActive = false;
  private overlayClock = label('', 'mirai-fullscreen-clock');
  private dateInHost = true;
  shoulder = 0;
  private drawerSpan = 0;
  private radius = 0;
  private compact = true;
  private active = false;
  private alive = true;
  private fullscreen = false;
  private fsInFullscreen = true;
  private fsMonitor = Main.layoutManager.primaryMonitor;
  private onAlign?: () => void;
  private paintKey = '';
  private sizeKey = '';
  private ringKey = '';
  private lastClockWidth = -1;

  constructor(
    private card: MediaCard,
    private open: (tab: Destination) => void,
    private onDismissMeeting: () => void = () => {},
  ) {
    this.hudBox.add_child(this.hudIcon);
    this.hudBox.add_child(this.hudTitle);
    this.hudReadout.add_child(this.meter);
    this.hudReadout.add_child(this.hudDetail);
    this.hudReadout.add_child(this.hudActions);
    this.meetingDismiss = iconButton(
      'Dismiss meeting chip',
      'window-close-symbolic',
      () => this.onDismissMeeting(),
      'mirai-small',
    );
    this.meetingBox.add_child(this.meetingIcon);
    this.meetingBox.add_child(this.meetingTitle);
    this.meetingBox.add_child(this.meetingDismiss);
    this.meetingTitle.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
    this.meetingTime.visible = false;
    this.overlayClock.visible = false;
    this.meter.add_style_class_name('mirai-level');
    for (const text of [this.hudTitle, this.hudDetail])
      text.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
    this.line.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
    this.lyricClone.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
    this.lyricClone.visible = false;
    this.lyricTrack.add_child(this.line);
    this.lyricTrack.add_child(this.lyricSpacer);
    this.lyricTrack.add_child(this.lyricClone);
    this.lyricClip.add_child(this.lyricTrack);
    this.lyricClip.connect('notify::mapped', () => {
      if (!this.lyricClip.mapped) this.stopLyricMarquee();
      else this.life.after('lyric-marquee', 16, () => this.syncLyricMarquee());
    });
    this.left.connect('notify::allocation', () => {
      if (this.lyricClip.mapped && this.line.visible)
        this.life.after('lyric-marquee', 16, () => this.syncLyricMarquee());
    });
    this.right.connect('notify::allocation', () => {
      if (this.banner && this.mediaActive && !this.hud) this.background.queue_repaint();
    });
    this.host.add_child(this.background);
    this.host.add_child(this.row);
    this.host.connect('destroy', () => {
      this.alive = false;
      this.stopLyricMarquee();
      this.life.close();
    });
    for (const [b, children] of [
      [this.left, [this.utility, card.waves, this.hudBox, this.meetingBox, this.ring, this.lyricClip]],
      [this.right, [this.music, card.small, this.time, this.meetingTime, this.hudReadout]],
    ] as const) {
      b.x_expand = true;
      b.y_align = Clutter.ActorAlign.FILL;
      // Only the native clock participates in the panel's height request.
      b.width = b.height = 0;
      b.y_expand = true;
      b.clip_to_allocation = true;
      const stack = new St.Widget({
        layout_manager: new Clutter.BinLayout(),
        x_align: center,
        y_align: center,
      });
      for (const child of children) {
        child.x_align = center;
        stack.add_child(child);
      }
      b.set_child(stack);
      b.connect('notify::hover', () => {
        if (b.hover) pop(stack, 1.05, 190);
      });
    }
    this.row.add_child(this.left);
    this.row.add_child(this.overlayClock);
    this.row.add_child(this.right);
    this.ring.connect('repaint', (area) => {
      const cr = area.get_context();
      const [w, h] = area.get_surface_size();
      const radius = Math.max(0, Math.min(w, h) / 2 - 2);
      const light = isLightAppearance(this.appearance);
      cr.setLineWidth(Math.max(2, w / 10));
      cr.arc(w / 2, h / 2, radius, 0, Math.PI * 2);
      if (light) cr.setSourceRGBA(0.08, 0.24, 0.48, 0.22);
      else cr.setSourceRGBA(0.65, 0.72, 1, 0.22);
      cr.stroke();
      cr.arc(w / 2, h / 2, radius, -Math.PI / 2, Math.PI * (2 * this.progress - 0.5));
      if (light) cr.setSourceRGBA(0.05, 0.34, 0.7, 1);
      else cr.setSourceRGBA(0.56, 0.93, 0.8, 1);
      cr.stroke();
      cr.$dispose();
    });
    this.background.connect('repaint', (area) => {
      const cr = area.get_context();
      const [w, height] = area.get_surface_size();
      const floating = this.compact && this.appearance === 'floating';
      const inset = floating ? height * 0.09 : 0;
      const h = height - 2 * inset;
      cr.translate(0, inset);
      const r = Math.min(
        this.compact ? this.shoulder : Math.max(this.shoulder, (w - this.drawerSpan) / 2),
        h / 2,
        w / 4,
      );
      const c = floating ? h / 2 : this.compact ? Math.min(this.radius, h - r, w / 4) : 0;
      const trace = (close = true) => {
        if (floating) {
          cr.moveTo(r + c, 0);
          cr.arcNegative(r + c, c, c, -Math.PI / 2, -Math.PI);
        } else {
          cr.moveTo(0, 0);
          cr.curveTo(r * 0.62, 0, r, r * 0.38, r, r);
        }
        cr.lineTo(r, h - c);
        cr.curveTo(r, h - c * 0.45, r + c * 0.45, h, r + c, h);
        cr.lineTo(w - r - c, h);
        cr.curveTo(w - r - c * 0.45, h, w - r, h - c * 0.45, w - r, h - c);
        if (floating) {
          cr.arcNegative(w - r - c, c, c, 0, -Math.PI / 2);
        } else {
          cr.lineTo(w - r, r);
          cr.curveTo(w - r, r * 0.38, w - r * 0.62, 0, w, 0);
        }
        if (close || floating) cr.closePath();
      };
      trace();
      const colors = barPaint(this.appearance, this.frosted);
      cr.setSourceRGBA(...colors.fill);
      cr.fill();
      if (this.banner && this.mediaActive && !this.hud) {
        const rightStart = Math.max(w / 2, this.row.x + this.right.x);
        const rightW = w - rightStart;
        if (rightW > 8 && h > 4) {
          cr.save();
          trace();
          cr.clip();
          cr.rectangle(rightStart, 0, rightW, h);
          cr.clip();
          const iw = this.banner.getWidth();
          const ih = this.banner.getHeight();
          if (iw > 0 && ih > 0) {
            const scale = Math.max(rightW / iw, h / ih);
            const drawW = iw * scale;
            const drawH = ih * scale;
            const visibleW = Math.max(1, rightW - r);
            const dx = rightStart + (visibleW - drawW) / 2;
            const dy = (h - drawH) / 2;
            cr.save();
            cr.translate(dx, dy);
            cr.scale(scale, scale);
            cr.setSourceSurface(this.banner as never, 0, 0);
            cr.paint();
            cr.restore();
            const fadeW = Math.min(rightW * 0.42, Math.max(24, rightW * 0.28));
            const grad = new cairoApi.LinearGradient(rightStart, 0, rightStart + fadeW, 0);
            const [fr, fg, fb, fa] = colors.fill;
            grad.addColorStopRGBA(0, fr, fg, fb, Math.max(fa, 0.96));
            grad.addColorStopRGBA(0.38, fr, fg, fb, fa * 0.6);
            grad.addColorStopRGBA(1, fr, fg, fb, 0);
            cr.setSource(grad as never);
            cr.rectangle(rightStart, 0, fadeW + 1, h);
            cr.fill();
          }
          cr.restore();
        }
      }
      if (this.compact) {
        const factor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        cr.save();
        trace();
        cr.clip();
        trace(false);
        cr.setSourceRGBA(...colors.stroke);
        cr.setLineWidth(0.4 * factor);
        cr.stroke();
        cr.restore();
      }
      cr.$dispose();
    });
  }

  mount(sync: () => void, hover: () => void, align: () => void) {
    this.onAlign = align;
    const {date, host, menu, life} = this;
    const slot = date.container;
    const expand = date.x_expand;
    const clockBox = date.get_first_child()!;
    const originalY = clockBox.translation_y;
    const originalClock = date.label_actor!.visible;
    this.calendar.hide();
    clockBox.insert_child_above(this.calendar, date.label_actor!);
    slot.set_child(null);
    this.row.insert_child_at_index(date, 1);
    date.add_style_class_name('mirai-clock-slot');
    date.x_expand = false;
    slot.set_child(host);
    life.own(() => {
      this.setFullscreen(false);
      clockBox.translation_y = originalY;
      date.label_actor!.visible = originalClock;
      this.calendar.destroy();
      host.remove_all_transitions();
      date.remove_style_class_name('mirai-clock-slot');
      this.row.remove_child(date);
      date.x_expand = expand;
      slot.set_child(date);
    });
    life.signal(host, host.connect('notify::hover', hover));
    life.signal(menu, menu.connect('open-state-changed', sync));
    const clock = date.label_actor!;
    life.signal(
      clock,
      clock.connect('notify::text', () => {
        if (this.overlayClock.visible) this.overlayClock.text = (clock as St.Label).text ?? '';
        const w = Math.ceil(date.get_preferred_width(-1)[1]);
        if (w !== this.lastClockWidth) {
          this.lastClockWidth = w;
          sync();
        }
      }),
    );
    // Width also changes when GNOME adds its unread/DND indicator.
    life.signal(
      date,
      date.connect('notify::width', () => life.after('measure', 1, sync)),
    );
    for (const actor of [host, slot, slot.get_parent()!])
      life.signal(
        actor,
        actor.connect('notify::allocation', () => life.after('align', 16, align)),
      );
  }

  get hasHud() {
    return !!this.hud;
  }

  get hasLyric() {
    return this.line.visible;
  }

  get ready() {
    return this.alive && this.host.mapped;
  }

  syncHover() {
    if (!this.alive) return;
    this.host.sync_hover();
    this.left.sync_hover();
    this.right.sync_hover();
  }

  private press(tab: Destination, isRight = false) {
    if (this.hud?.activate) this.hud.activate();
    else if (this.hud?.action) this.hud.action();
    else if (this.meetingActive && isRight && this.meetingLive && this.meetingLink) {
      try {
        Gio.AppInfo.launch_default_for_uri(this.meetingLink, null);
      } catch {
        this.open('tasks');
      }
    } else this.open(tab);
  }

  lyric(line: string, animate = true, expand = false) {
    const changed = this.line.text !== line;
    const modeChanged = this.lyricAnimate !== animate || this.lyricExpand !== expand;
    this.lyricAnimate = animate;
    this.lyricExpand = expand;
    if (expand) this.lyricClip.add_style_class_name('mirai-lyric-expand');
    else this.lyricClip.remove_style_class_name('mirai-lyric-expand');
    this.line.text = line;
    this.lyricClone.text = line;
    this.line.visible = this.lyricClip.visible = !!line;
    if (this.line.visible) {
      this.card.waves.visible = false;
      if (!this.hud && !this.meetingActive) this.left.accessible_name = line;
    }
    if (!line) {
      this.stopLyricMarquee();
      this.lyricClip.width = -1;
      return;
    }
    if (changed || modeChanged) {
      this.stopLyricMarquee();
      if (changed) {
        this.lyricClip.width = -1;
        slideIn(this.lyricClip, 4, 200);
      }
      this.life.after('lyric-marquee', 16, () => this.syncLyricMarquee());
    }
  }

  private stopLyricMarquee() {
    this.life.cancel('lyric-marquee');
    this.lyricTimeline?.stop();
    this.lyricTimeline = undefined;
    this.lyricTrack.translation_x = 0;
    this.lyricSpacer.visible = false;
    this.lyricClone.visible = false;
  }

  private syncLyricMarquee() {
    if (!this.alive || this.life.closed || !this.lyricClip.mapped || !this.line.visible || !this.line.text) {
      this.stopLyricMarquee();
      return;
    }
    if (this.lyricExpand && this.host.get_transition('width')) {
      this.stopLyricMarquee();
      this.lyricTrack.x_align = center;
      this.lyricClip.width = -1;
      this.line.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
      return;
    }
    const factor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const maxClip = Math.round((this.lyricExpand ? 360 : 150) * factor);
    const leftRoom = this.left.width > 0 ? Math.floor(this.left.width - 10 * factor) : maxClip;
    const available = this.lyricExpand ? leftRoom : Math.min(maxClip, leftRoom);
    if (available <= 0) return;
    this.line.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
    const textWidth = this.line.get_preferred_width(-1)[1];
    if (textWidth <= available + 1) {
      this.stopLyricMarquee();
      this.lyricTrack.x_align = center;
      this.lyricClip.width = -1;
      return;
    }
    if (this.lyricExpand || !this.lyricAnimate || !motionAllowed()) {
      this.stopLyricMarquee();
      this.lyricTrack.x_align = center;
      this.lyricClip.width = available;
      this.line.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
      return;
    }
    this.lyricClip.width = available;
    this.lyricTrack.x_align = Clutter.ActorAlign.START;
    const gap = Math.round(28 * factor);
    const distance = textWidth + gap;
    const pauseMs = 650;
    const moveMs = Math.max(2200, Math.round((distance / (42 * factor)) * 1000));
    const totalMs = pauseMs + moveMs;
    if (this.lyricTimeline && this.lyricSpacer.width === gap && this.lyricTimeline.get_duration() === totalMs)
      return;
    this.stopLyricMarquee();
    this.lyricSpacer.width = gap;
    this.lyricSpacer.visible = true;
    this.lyricClone.visible = true;
    const timeline = (this.lyricTimeline = Clutter.Timeline.new_for_actor(this.lyricClip, totalMs));
    timeline.set_repeat_count(-1);
    const pauseShare = pauseMs / totalMs;
    timeline.connect('new-frame', () => {
      const progress = timeline.get_progress();
      this.lyricTrack.translation_x =
        progress <= pauseShare ? 0 : -distance * ((progress - pauseShare) / (1 - pauseShare));
    });
    timeline.start();
  }

  lyricWidth(factor: number, maxSide = 170) {
    if (!this.line.visible) return 44;
    const mode = this.line.clutter_text.get_ellipsize();
    this.line.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
    const width = this.line.get_preferred_width(-1)[1];
    this.line.clutter_text.set_ellipsize(mode);
    return clamp(width / factor + 22, 56, maxSide);
  }

  setBanner(path: string) {
    if (path === this.bannerPath) return;
    this.bannerPath = path;
    try {
      this.banner = path ? cairoApi.ImageSurface.createFromPNG(path) : undefined;
    } catch {
      this.banner = undefined;
    }
    this.background.queue_repaint();
  }

  configure(showClock: boolean, style: string, frosted = true) {
    if (this.date.label_actor) this.date.label_actor.visible = showClock;
    this.calendar.visible = !showClock;
    this.appearance = normalizeAppearance(style);
    this.frosted = frosted;
    const light = isLightAppearance(this.appearance);
    if (light) this.host.add_style_class_name('mirai-light');
    else this.host.remove_style_class_name('mirai-light');
  }

  setActivity(
    media: boolean,
    focus: string,
    hasMedia: boolean,
    hasShelf: boolean,
    hud?: Hud,
    ring?: number,
    ringPage?: Destination,
    meeting?: {event: {title: string; link?: string}; live: boolean; minutesLeft: number},
  ) {
    const showMeeting = !hud && !focus && !this.line.visible && !!meeting;
    this.meetingActive = showMeeting;
    this.meetingLive = showMeeting && !!meeting?.live;
    this.meetingLink = showMeeting ? (meeting?.event.link ?? '') : '';
    this.meetingBox.visible = this.meetingTime.visible = showMeeting;
    this.ring.visible = !this.line.visible && !hud && !focus && !showMeeting && ring !== undefined;
    if (this.ring.visible) {
      const nextProgress = clamp(ring!, 0, 1);
      const factor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
      const size = Math.min(20 * factor, Math.max(10, Main.layoutManager.panelBox.height - 4 * factor));
      const nextRingKey = nextProgress.toFixed(3) + '|' + size + '|' + this.appearance;
      if (nextRingKey !== this.ringKey) {
        this.ringKey = nextRingKey;
        this.progress = nextProgress;
        this.ring.set_size(size, size);
        this.ring.queue_repaint();
      }
    } else {
      this.ringKey = '';
    }
    const prevBannerState = this.mediaActive && !this.hud;
    this.hud = hud;
    this.mediaActive = media && !focus;
    this.hudBox.visible = this.hudReadout.visible = !!hud;
    if (this.banner && prevBannerState !== (this.mediaActive && !this.hud))
      this.background.queue_repaint();
    if (hud) {
      this.card.waves.visible =
        this.card.small.visible =
        this.music.visible =
        this.utility.visible =
        this.time.visible =
          false;
      this.hudIcon.icon_name = hud.icon;
      const nextTitle = hud.title.replace(/\s+/g, ' ');
      const nextDetail = hud.detail.replace(/\s+/g, ' ');
      const titleChanged = this.hudTitle.text !== nextTitle;
      const detailChanged = this.hudDetail.text !== nextDetail;
      this.hudTitle.text = this.left.accessible_name = nextTitle;
      this.hudDetail.text = this.right.accessible_name = nextDetail;
      if (titleChanged) slideIn(this.hudTitle, 4, 190);
      if (detailChanged) pop(this.hudDetail, 1.045, 190);
      this.hudActions.destroy_all_children();
      const hasActions = !!hud.actions?.length;
      this.hudActions.visible = hasActions;
      if (hasActions) {
        for (const act of hud.actions!.slice(0, 2)) {
          this.hudActions.add_child(action(act.label, () => act.invoke(), 'mirai-preset'));
        }
      }
      this.hudDetail.visible = !hasActions;
      this.meter.visible = !hasActions && hud.level !== undefined;
      if (this.meter.visible) this.meter.value = clamp(hud.level!, 0, 1);
      return;
    }
    if (showMeeting && meeting) {
      this.card.waves.visible =
        this.card.small.visible =
        this.music.visible =
        this.utility.visible =
        this.time.visible =
          false;
      this.meetingIcon.icon_name = meeting.event.link ? 'camera-web-symbolic' : 'x-office-calendar-symbolic';
      this.meetingTitle.text = this.left.accessible_name = meeting.event.title;
      this.meetingTime.text = meeting.live
        ? meeting.event.link
          ? 'Live · Join'
          : 'Live · ' + meeting.minutesLeft + 'm'
        : 'in ' + meeting.minutesLeft + 'm';
      this.right.accessible_name = meeting.live && meeting.event.link ? 'Join meeting' : 'Open calendar';
      this.leftTab = 'tasks';
      this.rightTab = 'tasks';
      return;
    }
    this.leftTab =
      this.ring.visible && ringPage
        ? ringPage
        : media && hasMedia
          ? 'expanded'
          : hasShelf
            ? 'shelf'
            : focus
              ? 'timer'
              : 'expanded';
    this.rightTab = focus ? 'timer' : !hasMedia && hasShelf ? 'shelf' : 'expanded';
    this.left.accessible_name = this.ring.visible
      ? 'Progress ' + Math.round(this.progress * 100) + '%'
      : media && hasMedia
        ? 'Media'
        : hasShelf
          ? 'Shelf'
          : focus
            ? 'Focus timer'
            : 'Media';
    this.right.accessible_name =
      this.rightTab === 'timer' ? 'Focus timer' : this.rightTab === 'shelf' ? 'Shelf' : 'Media';
    this.utility.icon_name =
      !hasShelf && focus ? 'alarm-symbolic' : hasShelf ? 'folder-symbolic' : 'view-grid-symbolic';
    this.card.waves.visible = media && !this.ring.visible && !this.line.visible;
    this.utility.visible = !this.card.waves.visible && !this.ring.visible && !this.line.visible;
    if (this.line.visible) {
      this.leftTab = 'expanded';
      this.left.accessible_name = this.line.text;
    }
    this.card.small.visible = media && !focus && !this.banner;
    this.time.visible = !!focus;
    this.time.text = focus;
    this.music.visible = !media && !focus;
    this.music.icon_name = hasMedia ? 'audio-x-generic-symbolic' : 'pan-down-symbolic';
  }

  setDropHover(active: boolean) {
    if (active) this.host.add_style_class_name('mirai-drop-hover');
    else this.host.remove_style_class_name('mirai-drop-hover');
  }

  // Mutter hides the whole panel in fullscreen. If the user opts in, keep the same
  // date control at the screen edge and return it to its original slot on exit.
  // For non-primary overlays outside fullscreen, keep dateMenu in the primary panel
  // and display a synced clock label inside the overlay.
  setFullscreen(enabled: boolean, monitor = Main.layoutManager.primaryMonitor, inFullscreen = true) {
    if (
      enabled === this.fullscreen &&
      (!enabled || (this.fsMonitor === monitor && this.fsInFullscreen === inFullscreen))
    )
      return;
    const secondaryOverlay =
      enabled && !inFullscreen && !!monitor && monitor !== Main.layoutManager.primaryMonitor;
    if (this.fullscreen) {
      Main.layoutManager.removeChrome(this.host);
      this.host.remove_style_class_name('mirai-fullscreen-clock');
      this.host.height = -1;
      this.host.set_fixed_position_set(false);
      this.overlayClock.visible = false;
      if (!this.dateInHost) {
        this.date.container.set_child(null);
        this.row.insert_child_at_index(this.date, 1);
        this.dateInHost = true;
      }
      this.date.container.set_child(this.host);
    }
    this.fsMonitor = monitor;
    this.fsInFullscreen = inFullscreen;
    this.fullscreen = enabled;
    this.host.remove_all_transitions();
    if (enabled) {
      this.date.container.set_child(null);
      if (secondaryOverlay) {
        this.row.remove_child(this.date);
        this.date.container.set_child(this.date);
        this.dateInHost = false;
        this.overlayClock.text = (this.date.label_actor as St.Label | null)?.text ?? '';
        this.overlayClock.visible = true;
      }
      this.host.add_style_class_name('mirai-fullscreen-clock');
      Main.layoutManager.addChrome(this.host, {trackFullscreen: false, affectsStruts: false});
    }
  }

  setFocusText(time: string) {
    if (this.time.text !== time) this.time.text = time;
  }

  size(width: number, factor: number, duration: number, compact: boolean, radius: number) {
    this.shoulder = 8 * factor;
    this.drawerSpan = width;
    this.compact = compact;
    this.radius = radius * factor;
    const nextPaint = [
      Math.round(width),
      factor,
      Number(compact),
      Math.round(radius),
      this.appearance,
      Number(this.frosted),
      Number(this.fullscreen),
    ].join('|');
    if (nextPaint !== this.paintKey) {
      this.paintKey = nextPaint;
      this.background.queue_repaint();
    }
    const available = Math.max(12, Math.floor(Main.layoutManager.panelBox.height / factor) - 6);
    this.card.small.icon_size = Math.min(20, available);
    for (const glyph of [this.utility, this.music, this.hudIcon]) glyph.icon_size = Math.min(16, available);
    this.row.add_style_class_name('mirai-bar-active');
    const floating = compact && this.appearance === 'floating';
    const outer = floating ? 999 : compact ? Math.max(4, Math.round(radius) - 2) : 7;
    const inset = Math.min(4, Math.max(3, Math.ceil((Main.layoutManager.panelBox.height / factor) * 0.09) + 1));
    const leftStyle = floating
      ? `margin: ${inset}px 4px; border-radius: 999px;`
      : `border-radius: 7px 7px 7px ${outer}px;`;
    const rightStyle = floating
      ? `margin: ${inset}px 4px; border-radius: 999px;`
      : `border-radius: 7px 7px ${outer}px 7px;`;
    if (this.left.style !== leftStyle) this.left.style = leftStyle;
    if (this.right.style !== rightStyle) this.right.style = rightStyle;
    this.left.visible = this.right.visible = this.background.visible = true;
    const target = Math.ceil(width) + 2 * this.shoulder;
    const nextSize = target + '|' + Number(this.fullscreen);
    if (!this.active || nextSize !== this.sizeKey) {
      this.sizeKey = nextSize;
      const timing = {
        duration: this.active ? duration : 0,
        mode: Clutter.AnimationMode.EASE_OUT_QUINT,
        onComplete: () => {
          this.onAlign?.();
          if (this.lyricClip.mapped && this.line.visible) this.syncLyricMarquee();
        },
      };
      const monitor = this.fsMonitor ?? Main.layoutManager.primaryMonitor;
      if (this.fullscreen && monitor) {
        this.host.height = Main.layoutManager.panelBox.height;
        this.host.y = monitor.y;
        this.host.ease({x: monitor.x + (monitor.width - target) / 2, width: target, ...timing});
      } else {
        this.host.ease({width: target, ...timing});
      }
    }
    this.active = true;
  }

  hide() {
    this.active = false;
    this.paintKey = '';
    this.sizeKey = '';
    this.ringKey = '';
    this.lastClockWidth = -1;
    this.stopLyricMarquee();
    this.calendar.hide();
    this.date.label_actor!.show();
    this.host.remove_all_transitions();
    for (const item of [this.lyricClip, this.hudTitle, this.hudDetail]) {
      item.remove_all_transitions();
      item.opacity = 255;
      item.translation_y = 0;
      item.set_scale(1, 1);
    }
    this.host.width = -1;
    this.host.remove_style_class_name('mirai-light');
    this.row.remove_style_class_name('mirai-bar-active');
    this.left.visible = this.right.visible = this.background.visible = false;
  }

  destroy() {
    this.stopLyricMarquee();
    this.banner = undefined;
    this.life.close();
    this.host.destroy();
  }
}
