import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {allPages, pages, type Page} from '../core/pages';
import {Lifetime} from '../core/lifetime';
import {motionAllowed, pop, slideIn} from './compat';
import {button, center, icon, iconButton, label, row, space} from './widgets';

// Reserve a hit target for each full name. At rest the five symbols sit
// on an even grid, leaving a little extra space before the two utilities.
const targetWidths: Record<Page, number> = {expanded: 70, hub: 60, tasks: 86, shelf: 104, ask: 76};
const iconSpacing = 76;

export class Navigation {
  readonly actor = new St.BoxLayout({style_class: 'mirai-header', reactive: true});
  readonly buttons = new Map<Page, St.Button>();
  readonly life = new Lifetime();
  readonly order = allPages;
  private readonly names = new Map<St.Button, {reveal: St.Bin; pill: St.BoxLayout; offset: number}>();
  private readonly theme = St.ThemeContext.get_for_stage(global.stage);
  private shown?: St.Button;
  private busy = false;
  private tooltip = new St.Label({style_class: 'mirai-tooltip', visible: false, reactive: false});
  private hovered?: St.Button;

  constructor(
    private open: (tab: Page) => void,
    prefs: () => void,
    close: () => void,
  ) {
    let left = 0;
    for (const [i, id] of allPages.entries()) {
      const {name, icon: glyph} = pages[id];
      const b = button(name, () => this.open(id), 'mirai-tab');
      const width = targetWidths[id];
      b.style = 'width: ' + width + 'px;';
      const offset = targetWidths.expanded / 2 + i * iconSpacing - left - width / 2;
      left += width;
      // Only the inner pill changes width. The outer button keeps the same
      // hit target even while the pointer is crossing between two icons.
      const reveal = new St.Bin({clip_to_allocation: true, width: 0, opacity: 0});
      const caption = label(name, 'mirai-tab-label');
      caption.x_align = Clutter.ActorAlign.START;
      reveal.set_child(caption);
      const symbol = icon(glyph, 16);
      symbol.x_expand = true;
      symbol.x_align = center;
      const content = row(symbol, reveal);
      content.x_align = center;
      content.add_style_class_name('mirai-tab-content');
      b.set_child(content);
      this.buttons.set(id, b);
      this.names.set(b, {reveal, pill: content, offset});
      content.translation_x = offset * this.theme.scale_factor;
      b.connect('notify::hover', () => this.preview());
      b.connect('key-focus-in', () => this.preview());
      b.connect('key-focus-out', () => this.preview());
      this.actor.add_child(b);
    }
    this.actor.connect('notify::mapped', () => this.preview(true));
    this.life.signal(
      this.theme,
      this.theme.connect('notify::scale-factor', () => this.preview(true)),
    );
    this.actor.add_child(space());
    this.actor.add_child(iconButton('Preferences', 'preferences-system-symbolic', prefs));
    this.actor.add_child(iconButton('Collapse', 'pan-up-symbolic', close));
    Main.layoutManager.addTopChrome(this.tooltip, {affectsStruts: false});
    this.life.own(() => {
      Main.layoutManager.removeChrome(this.tooltip);
      this.tooltip.destroy();
    });
    for (const button of this.actor.get_children()) {
      if (!(button instanceof St.Button) || button.has_style_class_name('mirai-tab')) continue;
      const update = () => {
        if (this.life.closed) return;
        if (!button.hover || !button.mapped) {
          if (this.hovered === button) this.hideName();
          return;
        }
        this.hideName();
        this.hovered = button;
        this.watchHover();
        this.life.after('name', 360, () => {
          if (!button.mapped || !button.hover) return;
          this.tooltip.text = button.accessible_name ?? '';
          this.tooltip.show();
          const [x, y] = button.get_transformed_position();
          const [w, h] = button.get_transformed_size();
          const [left] = this.actor.get_transformed_position();
          const [width] = this.actor.get_transformed_size();
          const labelWidth = this.tooltip.get_preferred_width(-1)[1];
          this.tooltip.set_position(
            Math.round(Math.min(left + width - labelWidth, Math.max(left, x + (w - labelWidth) / 2))),
            Math.ceil(y + h + 3),
          );
          slideIn(this.tooltip, -4, 190);
        });
      };
      button.connect('notify::hover', update);
      button.connect('notify::mapped', update);
      button.connect('clicked', () => this.hideName());
    }
  }

  setTheme(tone: 'dark' | 'light' | 'sky-deep') {
    const cls =
      tone === 'light'
        ? 'mirai-tooltip mirai-light'
        : tone === 'sky-deep'
          ? 'mirai-tooltip mirai-sky-deep'
          : 'mirai-tooltip';
    if (this.tooltip.style_class !== cls) this.tooltip.style_class = cls;
  }

  private pointerOver(actor: Clutter.Actor) {
    if (!actor.mapped || !actor.visible) return false;
    const [px, py] = global.get_pointer();
    const [left, top] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    return width > 0 && height > 0 && px >= left && px <= left + width && py >= top && py <= top + height;
  }

  syncHover() {
    if (this.life.closed) return;
    if (this.hovered && (!this.hovered.mapped || !this.pointerOver(this.hovered))) {
      this.hovered.sync_hover();
      this.hideName();
    }
    if (this.shown && !this.shown.has_key_focus() && !this.pointerOver(this.shown)) {
      this.shown.sync_hover();
      this.preview();
    }
  }

  private watchHover() {
    this.life.cancel('hover-watch');
    if (this.life.closed || !this.actor.mapped || (!this.shown && !this.hovered)) return;
    this.life.after('hover-watch', 180, () => {
      if (this.life.closed || !this.actor.mapped) return;
      this.syncHover();
      if (this.shown || this.hovered) this.watchHover();
    });
  }

  private preview(reset = false) {
    if (this.life.closed) return;
    const buttons = [...this.names.keys()];
    const next = this.actor.mapped
      ? (buttons.find((b) => b.hover && this.pointerOver(b)) ?? buttons.find((b) => b.has_key_focus()))
      : undefined;
    if (!reset && next === this.shown) return;
    const previous = this.shown;
    this.shown = next;
    const animate = !reset && motionAllowed();
    for (const [button, {reveal, pill, offset}] of this.names) {
      const show = button === next;
      if (
        !reset &&
        !show &&
        button !== previous &&
        reveal.width === 0 &&
        reveal.opacity === 0 &&
        !reveal.get_transition('width')
      )
        continue;
      reveal.remove_all_transitions();
      pill.remove_transition('translation-x');
      if (reset) {
        const glyph = pill.get_first_child();
        if (glyph) {
          glyph.remove_transition('scale-x');
          glyph.remove_transition('scale-y');
          glyph.set_scale(1, 1);
        }
      }
      // Smooth left-to-right progressive reveal (H -> Hu -> Hub) with gentle deceleration.
      const duration = animate && (show || !next) ? (show ? 230 : 165) : 0;
      const mode = Clutter.AnimationMode.EASE_OUT_QUINT;
      pill.ease_property('translation-x', show ? 0 : offset * this.theme.scale_factor, {duration, mode});
      reveal.ease({
        width: show ? reveal.get_child()!.get_preferred_width(-1)[1] : 0,
        duration,
        mode,
      });
      reveal.ease({
        opacity: show ? 255 : 0,
        duration: duration ? Math.round(duration * (show ? 0.72 : 0.75)) : 0,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
      });
      if (animate && show) {
        const glyph = pill.get_first_child();
        if (glyph) pop(glyph, 1.05, 210);
      }
    }
    if (next && !next.has_key_focus()) this.watchHover();
    else if (!this.hovered) this.life.cancel('hover-watch');
  }

  private hideName() {
    if (this.life.closed) return;
    this.life.cancel('name');
    this.hovered = undefined;
    if (!this.shown) this.life.cancel('hover-watch');
    this.tooltip.hide();
  }

  select(key: string) {
    for (const [id, b] of this.buttons) b.checked = key === id;
  }

  step(current: Page | null, delta: number) {
    const i = current ? this.order.indexOf(current) : -1;
    this.open(this.order[i < 0 ? 0 : (i + delta + this.order.length) % this.order.length]);
  }

  scroll(current: Page | null, event: Clutter.Event) {
    if (this.busy) return Clutter.EVENT_STOP;
    const direction = event.get_scroll_direction();
    let delta = 0;
    if (direction === Clutter.ScrollDirection.SMOOTH) {
      const [x, y] = event.get_scroll_delta();
      delta = Math.abs(x) > Math.abs(y) ? x : y;
    } else delta = [Clutter.ScrollDirection.UP, Clutter.ScrollDirection.LEFT].includes(direction) ? -1 : 1;
    if (!delta) return Clutter.EVENT_PROPAGATE;
    this.step(current, Math.sign(delta));
    this.busy = true;
    this.life.after('wheel', 270, () => {
      this.busy = false;
    });
    return Clutter.EVENT_STOP;
  }
}
