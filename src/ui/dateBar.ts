import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Pango from 'gi://Pango';
import {BarLevel} from 'resource:///org/gnome/shell/ui/barLevel.js';
import {clamp} from '../core/format';
import {barPaint, isLightAppearance, normalizeAppearance, type Appearance} from '../core/surface';
import type {Hud} from '../core/system';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import type {PopupMenu} from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Lifetime} from '../core/lifetime';
import {pop, slideIn} from './compat';
import {button, center, icon, label} from './widgets';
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
  private left = button('Shelf', () => this.press(this.leftTab), 'mirai-side');
  private right = button('Media', () => this.press(this.rightTab), 'mirai-side');
  private utility = icon('folder-symbolic', 16);
  private music = icon('audio-x-generic-symbolic', 16);
  private time = label('', 'mirai-clock');
  private line = label('', 'mirai-panel-lyric');
  private calendar = icon('x-office-calendar-symbolic', 15);
  private ring = new St.DrawingArea({x_align: center, y_align: center});
  private progress = 0;
  private appearance: Appearance = 'sky-solid';
  private frosted = false;
  private leftTab: Destination = 'shelf';
  private rightTab: Destination = 'expanded';
  private hud?: Hud;
  private hudBox = new St.BoxLayout({style_class: 'mirai-hud', y_align: center, x_align: center});
  private hudIcon = icon('audio-volume-high-symbolic');
  private hudTitle = label('', 'mirai-label');
  private hudReadout = new St.BoxLayout({style_class: 'mirai-hud', y_align: center, x_align: center});
  private hudDetail = label('', 'mirai-caption');
  private meter = new BarLevel({y_align: center});
  shoulder = 0;
  private drawerSpan = 0;
  private radius = 0;
  private compact = true;
  private active = false;
  private alive = true;
  private fullscreen = false;
  private onAlign?: () => void;

  constructor(
    private card: MediaCard,
    private open: (tab: Destination) => void,
  ) {
    this.hudBox.add_child(this.hudIcon);
    this.hudBox.add_child(this.hudTitle);
    this.hudReadout.add_child(this.meter);
    this.hudReadout.add_child(this.hudDetail);
    this.meter.add_style_class_name('mirai-level');
    for (const text of [this.hudTitle, this.hudDetail, this.line])
      text.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
    this.host.add_child(this.background);
    this.host.add_child(this.row);
    this.host.connect('destroy', () => {
      this.alive = false;
      this.life.close();
    });
    for (const [b, children] of [
      [this.left, [this.utility, card.waves, this.hudBox, this.ring, this.line]],
      [this.right, [this.music, card.small, this.time, this.hudReadout]],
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
      cr.closePath();
      const colors = barPaint(this.appearance, this.frosted);
      cr.setSourceRGBA(...colors.fill);
      cr.fillPreserve();
      if (this.compact) {
        cr.setSourceRGBA(...colors.stroke);
        cr.setLineWidth(1.7);
        cr.stroke();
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
    date.x_expand = false;
    slot.set_child(host);
    life.own(() => {
      this.setFullscreen(false);
      clockBox.translation_y = originalY;
      date.label_actor!.visible = originalClock;
      this.calendar.destroy();
      host.remove_all_transitions();
      this.row.remove_child(date);
      date.x_expand = expand;
      slot.set_child(date);
    });
    life.signal(host, host.connect('notify::hover', hover));
    life.signal(menu, menu.connect('open-state-changed', sync));
    const clock = date.label_actor!;
    life.signal(clock, clock.connect('notify::text', sync));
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

  get ready() {
    return this.alive && this.host.mapped;
  }

  syncHover() {
    if (!this.alive) return;
    this.host.sync_hover();
    this.left.sync_hover();
    this.right.sync_hover();
  }

  private press(tab: Destination) {
    if (this.hud?.activate) this.hud.activate();
    else if (this.hud?.action) this.hud.action();
    else this.open(tab);
  }

  lyric(line: string) {
    const changed = this.line.text !== line;
    this.line.text = line;
    this.line.visible = !!line;
    if (changed && line) slideIn(this.line, 4, 200);
  }

  lyricWidth(factor: number) {
    return this.line.visible ? clamp(this.line.get_preferred_width(-1)[1] / factor + 22, 56, 170) : 44;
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
  ) {
    this.ring.visible = !this.line.visible && !hud && !focus && ring !== undefined;
    if (this.ring.visible) {
      this.progress = clamp(ring!, 0, 1);
      const factor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
      const size = Math.min(20 * factor, Math.max(10, Main.layoutManager.panelBox.height - 4 * factor));
      this.ring.set_size(size, size);
      this.ring.queue_repaint();
    }
    this.hud = hud;
    this.hudBox.visible = this.hudReadout.visible = !!hud;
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
      this.meter.visible = hud.level !== undefined;
      if (this.meter.visible) this.meter.value = clamp(hud.level!, 0, 1);
      return;
    }
    this.leftTab =
      this.ring.visible && ringPage ? ringPage : focus ? 'timer' : hasShelf ? 'shelf' : 'expanded';
    this.rightTab = focus ? 'timer' : !hasMedia && hasShelf ? 'shelf' : 'expanded';
    this.left.accessible_name = this.ring.visible
      ? 'Progress ' + Math.round(this.progress * 100) + '%'
      : focus
        ? 'Focus timer'
        : hasShelf
          ? 'Shelf'
          : 'Media';
    this.right.accessible_name =
      this.rightTab === 'timer' ? 'Focus timer' : this.rightTab === 'shelf' ? 'Shelf' : 'Media';
    this.utility.icon_name = focus ? 'alarm-symbolic' : hasShelf ? 'folder-symbolic' : 'view-grid-symbolic';
    this.card.waves.visible = media && !focus && !this.ring.visible && !this.line.visible;
    this.utility.visible = !this.card.waves.visible && !this.ring.visible && !this.line.visible;
    if (this.line.visible) {
      this.leftTab = 'expanded';
      this.left.accessible_name = this.line.text;
    }
    this.card.small.visible = media && !focus;
    this.time.visible = !!focus;
    this.time.text = focus;
    this.music.visible = !media && !focus;
    this.music.icon_name = hasMedia ? 'audio-x-generic-symbolic' : 'pan-down-symbolic';
  }

  // Mutter hides the whole panel in fullscreen. If the user opts in, keep the same
  // date control at the screen edge and return it to its original slot on exit.
  setFullscreen(enabled: boolean) {
    if (enabled === this.fullscreen) return;
    this.fullscreen = enabled;
    this.host.remove_all_transitions();
    if (enabled) {
      this.date.container.set_child(null);
      this.host.add_style_class_name('mirai-fullscreen-clock');
      Main.layoutManager.addChrome(this.host, {trackFullscreen: false, affectsStruts: false});
    } else {
      Main.layoutManager.removeChrome(this.host);
      this.host.remove_style_class_name('mirai-fullscreen-clock');
      this.host.height = -1;
      // The fullscreen host used stage coordinates. St.Bin otherwise preserves
      // that absolute X when it allocates its child back in the panel.
      this.host.set_fixed_position_set(false);
      this.date.container.set_child(this.host);
    }
  }

  size(width: number, factor: number, duration: number, compact: boolean, radius: number) {
    this.shoulder = 8 * factor;
    this.drawerSpan = width;
    this.compact = compact;
    this.radius = radius * factor;
    this.background.queue_repaint();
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
    const timing = {
      duration: this.active ? duration : 0,
      mode: Clutter.AnimationMode.EASE_OUT_QUINT,
      onComplete: () => this.onAlign?.(),
    };
    const monitor = Main.layoutManager.primaryMonitor;
    if (this.fullscreen && monitor) {
      this.host.height = Main.layoutManager.panelBox.height;
      this.host.y = monitor.y;
      this.host.ease({x: monitor.x + (monitor.width - target) / 2, width: target, ...timing});
    } else {
      this.host.ease({width: target, ...timing});
    }
    this.active = true;
  }

  hide() {
    this.active = false;
    this.calendar.hide();
    this.date.label_actor!.show();
    this.host.remove_all_transitions();
    for (const item of [this.line, this.hudTitle, this.hudDetail]) {
      item.remove_all_transitions();
      item.opacity = 255;
      item.translation_y = 0;
      item.set_scale(1, 1);
    }
    this.host.width = -1;
    this.row.remove_style_class_name('mirai-bar-active');
    this.left.visible = this.right.visible = this.background.visible = false;
  }

  destroy() {
    this.life.close();
    this.host.destroy();
  }
}
