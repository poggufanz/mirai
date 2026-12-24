// Loaded only by the throwaway test session, never packaged.
import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const uuid = 'mirai@local';
const dir = GLib.getenv('MIRAI_TEST_OUTPUT');
const wait = (ms) =>
  new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    }),
  );
async function until(test, timeout, message) {
  const end = GLib.get_monotonic_time() / 1000 + timeout;
  while (!test()) {
    if (GLib.get_monotonic_time() / 1000 > end) throw Error(message);
    await wait(40);
  }
}
// A frame rectangle can be correct while Shell is still scaling the window
// into place. Wait for the painted client before taking a picture or dragging.
async function waitForTray(shelf) {
  let stable = 0;
  await until(
    () => {
      const client = shelf.window?.get_compositor_private();
      if (!client?.mapped || client.opacity !== 255 || client.scale_x !== 1 || client.scale_y !== 1) {
        stable = 0;
        return false;
      }
      const rect = shelf.window.get_frame_rect();
      const [x, y] = client.get_transformed_position();
      const [width, height] = client.get_transformed_size();
      const error = Math.max(
        Math.abs(rect.x - x),
        Math.abs(rect.y - y),
        Math.abs(rect.width - width),
        Math.abs(rect.height - height),
      );
      stable = error < 1 ? stable + 1 : 0;
      return stable >= 4;
    },
    3500,
    'File tray did not settle at its final size and position',
  );
}
function virtualDevice(type) {
  const backend = global.stage.context?.get_backend() ?? Clutter.get_default_backend();
  return backend.get_default_seat().create_virtual_device(type);
}
function virtualKeys() {
  const keyboard = virtualDevice(Clutter.InputDeviceType.KEYBOARD_DEVICE);
  const event = (value, down) =>
    keyboard.notify_keyval(
      GLib.get_monotonic_time(),
      value,
      down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED,
    );
  return {
    key: async (...values) => {
      for (const v of values) {
        event(v, true);
        await wait(26);
      }
      for (const v of values.reverse()) {
        event(v, false);
        await wait(20);
      }
      await wait(70);
    },
  };
}
async function screenshot(state) {
  const stream = Gio.File.new_for_path(dir + '/' + state + '.png').replace(
    null,
    false,
    Gio.FileCreateFlags.NONE,
    null,
  );
  try {
    await new Shell.Screenshot().screenshot(false, stream);
  } finally {
    stream.close(null);
  }
}
const nodes = () => Main.layoutManager.uiGroup.get_children().filter((a) => a.name === 'mirai-notch');
function check(condition, message) {
  if (!condition) throw Error(message);
}
function report(file, data = 'ok') {
  GLib.file_set_contents(dir + '/' + file, data);
}

function* walk(node) {
  yield node;
  for (const child of node.get_children()) yield* walk(child);
}

const buttons = (root) => [...walk(root)].filter((n) => n instanceof St.Button);
const click = (root, name) => {
  const b = buttons(root).find((item) => item.accessible_name === name || item.label === name);
  check(b, 'Missing button ' + name);
  b.emit('clicked', 1);
};

export default class Probe extends Extension {
  enable() {
    this.date = Main.panel.statusArea.dateMenu;
    this.clock = this.date.label_actor;
    this.expand = this.date.x_expand;
    this.clockInset = this.date.get_first_child().translation_y;
    this.original = Main.osdWindowManager._showOsdWindow;
    this.sequence = 0;
    this.poll = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
      if (Main.layoutManager._startingUp) return GLib.SOURCE_CONTINUE;
      if (Main.overview.visible) {
        Main.overview.hide();
        return GLib.SOURCE_CONTINUE;
      }
      if (!this.ready) {
        this.ready = true;
        report('ready');
      }
      const request = dir + '/request-' + this.sequence;
      if (!this.busy && GLib.file_test(request, GLib.FileTest.EXISTS)) {
        const state = new TextDecoder().decode(GLib.file_get_contents(request)[1]).trim();
        this.busy = true;
        this.inspect(state)
          .then(() => {
            report('done-' + this.sequence++, state);
            this.busy = false;
          })
          .catch((e) => {
            report('failed', String(e) + '\n' + e.stack);
            console.error(e);
          });
      }
      return GLib.SOURCE_CONTINUE;
    });
  }

  measure(notch, name) {
    const {actor, navigation, shelf} = notch;
    const [x, y] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    const [, surfaceY] = notch.surface.get_transformed_position();
    const [, surfaceH] = notch.surface.get_transformed_size();
    check(
      Math.abs(surfaceY - y) < 1 && Math.abs(surfaceH - height) < 1,
      name + ' surface detached inside notch ' + [surfaceY, y, surfaceH, height],
    );
    const scale = notch.settings.get_double('notch-scale');
    const factor = notch.theme.scale_factor;
    const unit = scale * factor;
    const rect = shelf.window?.get_frame_rect();
    if (rect) {
      check(
        rect.y >= y + height - 2 &&
          rect.y <= y + height &&
          Math.abs(rect.x - x) < 1.1 &&
          Math.abs(rect.width - width) <= factor,
        name + ' detached GTK surface',
      );
      if (notch.frost.visible) {
        const {frost} = shelf;
        check(frost?.mapped && frost.get_effect('glass') && !frost.reactive, name + ' missing GTK blur');
        const client = shelf.window.get_compositor_private();
        check(client.get_previous_sibling() === frost.get_parent(), name + ' tray blur out of order');
        const [fx, fy] = frost.get_transformed_position();
        const [fw, fh] = frost.get_transformed_size();
        check(
          Math.abs(fx - rect.x) < 1 &&
            Math.abs(fy - rect.y) < 1 &&
            Math.abs(fw - rect.width) < 1 &&
            Math.abs(fh + 16 * factor - rect.height) < 1,
          name + ' backdrop detached from tray ' + [fx, fy, fw, fh, rect.x, rect.y, rect.width, rect.height],
        );
      }
    }
    const total = Math.round((height + (rect?.height ?? 0)) / unit);
    check(total <= 400 && total > 90, name + ' height out of range ' + total);
    check(Math.abs(width / unit - 488) < 1, name + ' inconsistent width ' + width);
    check(Math.abs(y - Main.layoutManager.panelBox.height) < 1, name + ' detached from the clock');
    const expected = ['Media', 'Hub', 'Calendar', 'Shelf & OCR', 'Mirai AI'];
    check(navigation.buttons.size === 5, 'Expected exactly five tabs');
    const positions = [];
    let right = x;
    let selected = 0;
    for (const [i, button] of navigation.actor.get_children().slice(0, 5).entries()) {
      check(button.mapped && button.accessible_name === expected[i], name + ' navigation order ' + i);
      const [left, top] = button.get_transformed_position();
      const [w] = button.get_transformed_size();
      check(left >= right - 0.1 && w > 0 && left + w <= x + width, name + ' tabs overlap');
      right = left + w;
      positions.push([left - x, top - y, w].map((v) => Math.round(v / unit)));
      if (button.checked) selected++;
    }
    check(selected === 1, name + ' wrong number of active tabs');
    if (scale === 1) {
      this.positions ??= JSON.stringify(positions);
      check(this.positions === JSON.stringify(positions), name + ' tabs moved ' + JSON.stringify(positions));
    }
    const panel = notch.content.style;
    const style = notch.settings.get_string('appearance');
    const expectedTop =
      style === 'sky-glass' || style === 'sky-solid'
        ? 'rgba(142, 197, 252,'
        : style === 'sky-deep'
          ? 'rgba(22, 74, 146,'
          : style === 'black'
            ? 'rgba(0, 0, 0,'
            : 'rgba(25, 28, 36,';
    check(
      panel.includes(expectedTop) && panel.includes(shelf.surface),
      name + ' inconsistent surface ' + style + ' ' + panel,
    );
    this.dimensions ??= {};
    this.dimensions[name] = {width: Math.round(width / unit), height: total, tray: rect?.height ?? 0};
    report('drawers.json', JSON.stringify(this.dimensions, null, 2));
  }

  async inspect(state) {
    const ext = Main.extensionManager.lookup(uuid);
    check(ext, 'Extension missing');
    if (state === 'baseline') {
      // Minimal containers announce missing GDM before the extension is enabled.
      if (Main.messageTray._notification) {
        Main.messageTray._notification.destroy();
        await wait(650);
      }
      check(!Main.messageTray.visible, 'Startup banner covers the baseline');
      this.panelHeight = Main.layoutManager.panelBox.height;
      report('panel-height', String(this.panelHeight));
      await screenshot('baseline');
      const saved = Main.panel.height_set ? Main.panel.height : -1;
      try {
        for (const height of [24, 28, 36, 44]) {
          Main.panel.height = height;
          await wait(180);
          await screenshot('baseline-' + height);
        }
      } finally {
        Main.panel.height = saved;
      }
      await wait(230);
      return;
    }
    if (state === 'off') {
      const {lifetimes, player, card, bar} = this.snapshot;
      for (const life of lifetimes) {
        check(
          life.closed && life.timers.size === 0 && life.cleanup.length === 0,
          'Signal handlers or timeouts left registered',
        );
      }
      check(
        !card.wave && !card.title.timeline && !card.artist.timeline && !card.source.timeline && !bar.lyricTimeline,
        'Animation leaked',
      );
      check(
        this.date.container.get_child() === this.date &&
          this.date.x_expand === this.expand &&
          this.date.label_actor === this.clock &&
          this.date.get_first_child().translation_y === this.clockInset &&
          !Main.layoutManager.uiGroup.get_children().some((a) => a.name === 'mirai-date-bar'),
        'Date menu not restored',
      );
      check(player.cancel.is_cancelled() && !player.players.size, 'D-Bus watchers leaked');
      this.snapshot = null;
      check(ext.state === 2 && !ext.stateObj.notch && nodes().length === 0, 'Chrome or instance leaked');
      check(Main.osdWindowManager._showOsdWindow === this.original, 'OSD routing leaked');
      check(
        !global.get_window_actors().some((a) => a.get_meta_window()?.get_title() === 'File shelf'),
        'Tray leaked',
      );
      check(
        !global.window_group.get_children().some((a) => a.name === 'mirai-tray-backdrop'),
        'GTK blur remained after disable',
      );
      console.log('MIRAI disable cleanup passed');
      return;
    }
    check(ext.state === 1, 'Extension state ' + ext.state + ' ' + ext.error);
    const notch = ext.stateObj.notch;
    const actor = notch.actor;
    this.snapshot = {
      lifetimes: [
        notch.life,
        notch.bar.life,
        notch.card.scope,
        notch.card.title.life,
        notch.card.artist.life,
        notch.card.source.life,
        notch.shelf.life,
        notch.planner.life,
        notch.ask.life,
        notch.services.life,
        notch.navigation.life,
        notch.pomodoro.life,
        notch.power.scope,
        notch.shelf.tray,
        notch.system?.scope,
        notch.system?.sink,
        notch.player?.scope,
      ].filter(Boolean),
      player: notch.player,
      card: notch.card,
      bar: notch.bar,
    };
    check(nodes().length === 1 && notch.bar.host.mapped, 'Notch not visible');
    check(Main.layoutManager.panelBox.height === this.panelHeight, 'Panel height changed');
    const compact = () => {
      const host = notch.bar.host;
      const [hostLeft, top] = host.get_transformed_position();
      const [hostWidth, height] = host.get_transformed_size();
      check(
        !actor.mapped && !actor.reactive && !actor.visible && actor.height === 0,
        'Compact drawer has an input or paint surface',
      );
      check(host.clip_to_allocation && top + height <= this.panelHeight, 'Notch overhang');
      const [leftX] = notch.bar.left.get_transformed_position();
      const [rightX] = notch.bar.right.get_transformed_position();
      const [rightW] = notch.bar.right.get_transformed_size();
      check(
        leftX >= hostLeft + notch.bar.shoulder - 0.5 &&
          rightX + rightW <= hostLeft + hostWidth - notch.bar.shoulder + 0.5,
        'Side buttons overflow notch shoulders ' +
          JSON.stringify({hostLeft, hostWidth, shoulder: notch.bar.shoulder, leftX, rightEnd: rightX + rightW}),
      );
      for (const item of [
        this.clock,
        notch.bar.left,
        notch.bar.right,
        notch.card.small,
        notch.bar.hudBox,
        notch.bar.time,
      ]) {
        if (!item.mapped) continue;
        const [, y] = item.get_transformed_position();
        const [w, h] = item.get_transformed_size();
        check(
          y >= top && y + h <= top + height && w > 0 && h > 0,
          'Content outside panel ' + item + ' ' + JSON.stringify({y, w, h, top, height}),
        );
      }
    };
    if (state === 'navigation') {
      const {navigation} = notch;
      const tabs = [...navigation.buttons.values()];
      const pointer = virtualDevice(Clutter.InputDeviceType.POINTER_DEVICE);
      const move = (item) => {
        const [x, y] = item.get_transformed_position();
        const [w, h] = item.get_transformed_size();
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x + w / 2, y + h / 2);
      };
      pointer.notify_absolute_motion(GLib.get_monotonic_time(), 380, 520);
      await wait(800);
      check(!Main.overview.visible && !notch.hidden, 'Overview covered navigation');
      notch.open('hub');
      await until(
        () => notch.viewport.width === 456 * notch.theme.scale_factor && !actor.get_transition('width'),
        1800,
        'Drawer did not finish opening',
      );
      await wait(300);
      const positions = () =>
        JSON.stringify(
          [...buttons(navigation.actor), notch.viewport].map((item) =>
            [...item.get_transformed_position(), ...item.get_transformed_size()].map(Math.round),
          ),
        );
      const baseline = positions();
      const iconCenters = tabs.map((tab) => {
        const icon = tab.get_child().get_first_child();
        return icon.get_transformed_position()[0] + icon.width / 2;
      });
      const gap = iconCenters[1] - iconCenters[0];
      check(
        iconCenters.every((center, i) => Math.abs(center - iconCenters[0] - gap * i) <= 1),
        'Uneven tab spacing ' + iconCenters,
      );
      const names = ['media', 'hub', 'calendar', 'shelf', 'ai'];
      const verify = (index) => {
        check(notch.tab === 'hub' && tabs[1].checked, 'Preview changed the selected tab');
        check(positions() === baseline, 'Preview moved a target or the viewport ' + positions() + baseline);
        for (const [i, tab] of tabs.entries()) {
          const caption = [...walk(tab)].find((item) => item instanceof St.Label);
          check(caption.text === tab.accessible_name, 'Tab lost its accessible name');
          const reveal = caption.get_parent();
          const desired = caption.get_preferred_width(-1)[1];
          const pill = tab.get_child();
          const icon = pill.get_first_child();
          const [left] = pill.get_transformed_position();
          const [iconLeft] = icon.get_transformed_position();
          const [right] = reveal.get_transformed_position();
          if (index === i) {
            check(
              right + desired <= left + pill.width - 3 * notch.theme.scale_factor,
              'Caption overran ' + caption.text + ' pill ' + [right, desired, left, pill.width],
            );
            check(
              reveal.mapped && reveal.opacity === 255 && reveal.width >= desired,
              'Clipped ' + caption.text + ' label ' + [reveal.width, desired, reveal.opacity, tab.hover],
            );
          } else {
            check(reveal.width === 0 && !reveal.opacity, 'Persistent label ' + caption.text);
            check(Math.abs(iconLeft + icon.width / 2 - iconCenters[i]) <= 1, 'Icon moved ' + caption.text);
            check(
              Math.abs(iconLeft + icon.width / 2 - left - pill.width / 2) <= 1,
              'Off-center icon ' + caption.text + [iconLeft, icon.width, left, pill.width],
            );
          }
        }
      };
      verify(-1);
      await screenshot('nav-rest');
      for (const [i, tab] of tabs.entries()) {
        move(tab);
        await wait(270);
        check(tab.hover, 'Pointer missed ' + tab.accessible_name);
        await screenshot('nav-' + names[i]);
        verify(i);
      }
      for (const i of [3, 0, 4, 2, 1]) {
        move(tabs[i]);
        await wait(32);
      }
      await wait(250);
      verify(1);
      move(notch.viewport);
      await wait(200);
      verify(-1);
      // Simulate stale Clutter hover when the pointer jumps straight onto a Wayland client window.
      move(tabs[3]);
      await wait(260);
      verify(3);
      pointer.notify_absolute_motion(GLib.get_monotonic_time(), 380, 520);
      tabs[3].set_hover(true);
      await wait(420);
      verify(-1);
      tabs[3].sync_hover();
      tabs[2].grab_key_focus();
      await wait(240);
      verify(2);
      global.stage.set_key_focus(null);
      await wait(180);
      verify(-1);
      const st = St.Settings.get();
      if (st.inhibit_animations && st.uninhibit_animations) {
        st.inhibit_animations();
        try {
          tabs[3].grab_key_focus();
          const {reveal, pill} = navigation.names.get(tabs[3]);
          check(
            reveal.opacity === 255 &&
              !reveal.get_transition('width') &&
              !pill.get_transition('translation-x'),
            'Reduced motion animated a tab name',
          );
          global.stage.set_key_focus(null);
          check(!reveal.opacity && !reveal.width, 'Reduced motion left the tab name visible');
        } finally {
          st.uninhibit_animations();
        }
      }
      move(tabs[2]);
      await wait(220);
      for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED]) {
        pointer.notify_button(GLib.get_monotonic_time(), 1, state);
        await wait(65);
      }
      await wait(310);
      check(notch.tab === 'tasks' && tabs[2].checked, 'Click did not open Calendar');
      move(notch.viewport);
      await wait(200);
      check(
        [...navigation.names.values()].every(({reveal}) => !reveal.opacity && !reveal.width),
        'Click pinned a label after leaving the row',
      );
      move(tabs[3]);
      await wait(50);
      notch.close();
      pointer.notify_absolute_motion(GLib.get_monotonic_time(), 380, 520);
      await wait(200);
      notch.open('hub');
      await wait(370);
      verify(-1);
      notch.close();
      console.log('MIRAI compact tabs, pointer previews, keyboard focus, selection and reopening passed');
      return;
    }
    if (state === 'transfer' || state === 'clipboard') {
      const w = global
        .get_window_actors()
        .map((a) => a.get_meta_window())
        .find((window) => window?.get_title() === 'Notch transfer test');
      check(w, 'GTK shelf client missing');
      w.move_frame(false, 120, 420);
      const seat = (global.stage.context?.get_backend() ?? Clutter.get_default_backend()).get_default_seat();
      const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
      const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
      const press = (down) =>
        pointer.notify_button(
          GLib.get_monotonic_time(),
          1,
          down ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED,
        );
      const drag = async (x, y, x2, y2) => {
        move(x, y);
        await wait(160);
        press(true);
        await wait(80);
        for (let i = 1; i <= 24; i++) {
          move(x + ((x2 - x) * i) / 24, y + ((y2 - y) * i) / 24);
          await wait(25);
        }
        await wait(260);
        press(false);
        await wait(400);
      };
      await wait(400);
      for (const pos of [
        [120, 480],
        [600, 350],
      ]) {
        move(...pos);
        await wait(100);
      }
      // A new virtual pointer can enter the activities hot corner on its first event.
      await wait(800);
      check(!Main.overview.visible && !notch.hidden, 'Overview covered the clock');
      if (state === 'clipboard') {
        const {shelf, settings} = notch;
        const clip = St.Clipboard.get_default();
        const copy = (text) => clip.set_text(St.ClipboardType.CLIPBOARD, text);
        const read = () =>
          new Promise((resolve) => clip.get_text(St.ClipboardType.CLIPBOARD, (_clip, text) => resolve(text)));
        const get = (name) => new TextDecoder().decode(GLib.file_get_contents(dir + '/' + name)[1]);
        const key = virtualKeys().key;
        settings.set_int('history-size', 5);
        settings.set_boolean('enable-clipboard', true);
        for (let i = 0; i < 7; i++) {
          copy('Note ' + i);
          await wait(100);
        }
        await until(
          () => shelf.history.items.length === 5,
          1400,
          'Clipboard history did not collect plain text',
        );
        check(
          shelf.history.items[0] === 'Note 6' && shelf.history.items[4] === 'Note 2',
          'Wrong history order',
        );
        copy('Note 4');
        await wait(200);
        check(
          shelf.history.items.length === 5 && shelf.history.items[0] === 'Note 4',
          'Duplicate clipboard entry',
        );
        notch.open('shelf');
        await waitForTray(shelf);
        const tray = shelf.window.get_frame_rect();
        const x = w.get_frame_rect().x + 100,
          y = w.get_frame_rect().y + 60;
        const click = async (x, y) => {
          move(tray.x + x, tray.y + y);
          await wait(100);
          press(true);
          await wait(65);
          press(false);
          await wait(260);
        };
        report('multiple');
        await drag(x, y, tray.x + 125, tray.y + 90);
        await until(() => shelf.files.length === 3, 1500, 'Multi-file drop failed');
        this.measure(notch, 'multi');
        await screenshot('multi');
        await click(tray.width - 95, 21);
        await click(90, 65);
        await click(90, 108);
        await screenshot('selected');
        await drag(tray.x + 75, tray.y + 65, x, y);
        // The receiving GTK client can finish the drop after the pointer has
        // been released. Its previous one-file result stays on disk until then.
        const selection = shelf.files.slice(0, 2).join('\n');
        await until(() => get('received') === selection, 1800, 'Multi-file drag failed');
        await drag(tray.x + 75, tray.y + 65, 1100, 650);
        check(shelf.files.length >= 2, 'Cancelled drag removed files');
        await click(tray.width - 48, 21);
        check(shelf.files.length <= 1, 'Removing selected group failed');
        if (shelf.files.length) await click(tray.width - 33, 21);
        check(
          !shelf.files.length && get('agenda.txt') === 'Original content',
          'Clear modified an original file',
        );
        report('offer-text');
        await drag(x, y, tray.x + 125, tray.y + 90);
        check(shelf.texts[0] === 'Text from another app', 'Text card drop failed');
        this.measure(notch, 'text-card');
        await screenshot('text-card');
        await click(83, 65);
        check((await read()) === 'Text from another app', 'Text card copy failed');
        await drag(tray.x + 75, tray.y + 65, x, y);
        await until(
          () => GLib.file_test(dir + '/text-received', GLib.FileTest.EXISTS),
          1800,
          'Text drag did not reach the receiving client',
        );
        check(get('text-received') === 'Text from another app', 'Text drag failed');
        await click(tray.width - 165, 21);
        this.measure(notch, 'clipboard');
        await screenshot('clipboard');
        await click(83, 107);
        check((await read())?.startsWith('Note'), 'History copy failed');
        await click(tray.width - 32, 21);
        check(!shelf.history.items.length, 'History clear failed');
        copy('Disposable');
        await wait(220);
        check(shelf.history.items.length === 1, 'Live clipboard changes failed');
        settings.reset('enable-clipboard');
        settings.reset('history-size');
        check(!shelf.history.enabled && shelf.history.items.length === 0, 'History remained after disable');
        await key(Clutter.KEY_Escape);
        await wait(400);
        check(!shelf.window && !actor.visible, 'Escape did not close the shelf');
        settings.set_boolean('enable-shelf', false);
        check(!shelf.files.length && !shelf.texts.length, 'Disabling shelf retained user data');
        settings.reset('enable-shelf');
        console.log('MIRAI GTK multi-file, cancel, removal, text, history and cleanup passed');
        return;
      }

      for (const pos of [
        [718, 17],
        [722, 16],
      ]) {
        move(...pos);
        await wait(90);
      }
      await wait(600);
      check(notch.last === 'expanded', 'Hover failed');
      await wait(1200);
      await screenshot('hover');
      check(
        notch.last === 'expanded' && notch.body.opacity === 255 && Math.abs(actor.width - 488) < 1,
        'Hover did not settle',
      );
      move(720, 90);
      await wait(500);
      check(notch.last === 'expanded', 'Hover lost when entering the drawer');
      // Clicking a control inside a hover-opened drawer must not pin it or reset user state.
      press(true);
      await wait(40);
      press(false);
      await wait(120);
      const prevSplit = notch.card.showSplitLyrics;
      notch.card.lyricsToggle.emit('clicked', 1);
      await wait(120);
      check(
        !notch.pinned && notch.card.showSplitLyrics !== prevSplit,
        'Click inside hover drawer pinned it or failed to toggle state',
      );
      move(250, 500);
      notch.bar.host.set_hover(true);
      await wait(700);
      check(
        notch.last === 'idle' && notch.card.showSplitLyrics !== prevSplit,
        'Hover dismissal failed after in-drawer click or reset user state',
      );
      for (const pos of [
        [718, 17],
        [722, 16],
      ]) {
        move(...pos);
        await wait(90);
      }
      await wait(600);
      check(
        notch.last === 'expanded' && !notch.pinned && notch.card.showSplitLyrics !== prevSplit,
        'Hover reopen reset user state after in-drawer click',
      );
      notch.card.lyricsToggle.emit('clicked', 1);
      move(250, 500);
      await until(() => notch.last === 'idle', 1400, 'Second hover dismissal failed ' + notch.last + ' ' + notch.pinned);
      notch.bar.host.sync_hover();
      move(720, 16);
      await wait(60);
      press(true);
      await wait(45);
      press(false);
      await wait(480);
      check(this.date.menu.isOpen && !actor.visible, 'Clock click did not open the native calendar');
      await screenshot('calendar');
      this.date.menu.close();
      move(240, 480);
      await wait(550);
      check(notch.bar.left.mapped && !this.date.menu.isOpen, 'Clock did not return');
      const [rx, ry] = notch.bar.right.get_transformed_position();
      move(rx + 18, ry + 16);
      await wait(60);
      press(true);
      await wait(45);
      press(false);
      await wait(460);
      check(notch.last === 'expanded' && notch.pinned, 'Click did not pin the notch');
      notch.navigation.buttons.get('shelf').emit('clicked', 1);
      await waitForTray(notch.shelf);
      const tray = notch.shelf.window.get_frame_rect();
      const test = w.get_frame_rect();
      const x = test.x + 100,
        y = test.y + 60;
      await drag(x, y, tray.x + 125, tray.y + 90);
      check(notch.shelf.files.length === 1, 'File drop failed');
      this.measure(notch, 'file');
      await screenshot('file');
      notch.close();
      await wait(380);
      notch.open('shelf');
      await waitForTray(notch.shelf);
      check(notch.shelf.files.length === 1, 'Shelf lost its file');
      this.measure(notch, 'reopened-shelf');
      await screenshot('reopened-shelf');
      const reopened = notch.shelf.window.get_frame_rect();
      await drag(reopened.x + 75, reopened.y + 73, x, y);
      await until(() => GLib.file_test(dir + '/received', GLib.FileTest.EXISTS), 1800, 'Drag out failed');
      const value = new TextDecoder().decode(GLib.file_get_contents(dir + '/received')[1]);
      check(value === Gio.File.new_for_path(dir + '/transfer sample.txt').get_uri(), 'File URI changed');
      notch.close();
      await wait(500);
      w.make_fullscreen();
      await wait(850);
      check(!actor.visible && !notch.bar.left.mapped, 'Fullscreen did not hide the notch');
      notch.settings.set_boolean('hide-fullscreen', false);
      await wait(400);
      check(
        notch.bar.left.mapped && this.clock.mapped && notch.bar.host.mapped,
        'Fullscreen switch did not restore the clock',
      );
      await screenshot('fullscreen');
      w.unmake_fullscreen();
      await wait(650);
      notch.settings.reset('hide-fullscreen');
      check(this.date.container.contains(this.date) && this.clock.mapped, 'Clock not restored to panel');
      await wait(400);
      compact();
      const center = this.clock.get_transformed_position()[0] + this.clock.get_transformed_size()[0] / 2;
      check(Math.abs(center - 720) < 1.5, 'Native clock shifted after fullscreen ' + center);
      await screenshot('restored');
      console.log('MIRAI hover, native calendar, click, file round trip and fullscreen passed');
      return;
    }
    if (state === 'player') {
      check(
        notch.last === 'media' &&
          notch.media?.title.includes('Across the Quiet Islands') &&
          notch.media.artist === 'North · South' &&
          notch.media.position >= 30,
        'MPRIS discovery or metadata failed',
      );
      // A neighbouring centre-panel indicator shifts the real clock away from the screen midpoint.
      const neighbour = new St.Widget({width: 112});
      const box = this.date.container.get_parent();
      box.insert_child_at_index(neighbour, 0);
      try {
        await wait(400);
        const mid = (a) => a.get_transformed_position()[0] + a.get_transformed_size()[0] / 2;
        check(
          Math.abs(mid(notch.bar.host) - mid(this.clock)) < 1.5 && mid(notch.bar.host) > 760,
          'Detached from shifted clock',
        );
        notch.open('expanded');
        await wait(100);
        check(
          // The animated panel and the button each get an integer allocation.
          Math.abs(mid(actor) - mid(this.clock)) <= 2,
          'Detached while expanding beside another indicator ' +
            JSON.stringify({
              actor: mid(actor),
              clock: mid(this.clock),
              anchor: notch.anchor,
              x: actor.x,
              width: actor.width,
              host: mid(notch.bar.host),
            }),
        );
        await wait(350);
        check(Math.abs(mid(actor) - mid(this.clock)) < 1.5, 'Detached after expanding');
        const checkSeam = (tag) => {
          const [hx, hy] = notch.bar.host.get_transformed_position();
          const [hw, hh] = notch.bar.host.get_transformed_size();
          const [ax, ay] = actor.get_transformed_position();
          const [aw] = actor.get_transformed_size();
          const r = Math.min(Math.max(notch.bar.shoulder, (hw - notch.bar.drawerSpan) / 2), hh / 2, hw / 4);
          check(
            Math.abs(ax - (hx + r)) <= 0.25 &&
              Math.abs(ax + aw - (hx + hw - r)) <= 0.25 &&
              Math.abs(ay - (hy + hh)) <= 0.25,
            `Seam misaligned (${tag}) ` +
              JSON.stringify({hx, hy, hw, hh, ax, ay, aw, r, span: notch.bar.drawerSpan}),
          );
        };
        checkSeam('even-neighbour');
        neighbour.width = 111;
        await wait(350);
        checkSeam('odd-neighbour');
        notch.close();
        await wait(350);
      } finally {
        neighbour.destroy();
      }
      await wait(350);
      console.log('MIRAI shared panel alignment passed');
      const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
      const initialWidth = actor.width;
      const panelStyle = Main.panel.style;
      try {
        Main.panel.style = 'background-color: #111216;';
        desktop.set_string('clock-format', '12h');
        await wait(550);
        compact();
        await screenshot('clock-12h');
        desktop.set_boolean('clock-show-seconds', true);
        desktop.set_boolean('clock-show-weekday', true);
        await wait(1400);
        check(
          actor.width > initialWidth &&
            Math.abs(actor.width + 16 - notch.bar.host.width) < 1 &&
            /[:∶]/.test(this.clock.text),
          'Clock format change did not resize the notch ' +
            JSON.stringify({
              before: initialWidth,
              after: actor.width,
              host: notch.bar.host.width,
              text: this.clock.text,
            }),
        );
        compact();
        await screenshot('wide-clock');
        console.log('MIRAI clock format and weekday resize passed');
      } finally {
        Main.panel.style = panelStyle;
        for (const k of ['clock-format', 'clock-show-seconds', 'clock-show-weekday']) desktop.reset(k);
      }
      await wait(500);
      check(
        notch.card.waves.mapped && notch.card.small.mapped && notch.card.wave && this.clock.mapped,
        'Long title displaced clock or activity',
      );
      notch.bar.right.emit('clicked', 1);
      await wait(480);
      check(notch.card.actor.mapped && notch.card.seek.reactive, 'Player did not expand');
      await screenshot('long-track');
      check(notch.player.count === 2 && notch.card.cover.reactive, 'Second player undiscovered');
      const cool = notch.artwork.tint.join();
      check(cool !== '33,40,54' && notch.artwork.tint[2] > notch.artwork.tint[0], 'Album used fallback tint');
      notch.card.cover.emit('clicked', 1);
      await until(
        () => notch.artwork.tint[0] > notch.artwork.tint[2],
        1500,
        'Warm album did not change surface',
      );
      check(notch.media.title === 'Morning signal' && !notch.media.playing, 'Player switching failed');
      await wait(340);
      this.measure(notch, 'warm-album');
      await screenshot('warm-album');
      notch.card.cover.emit('clicked', 1);
      await until(() => notch.artwork.tint.join() === cool, 1500, 'Original album tint did not return');
      notch.card.cover.emit('clicked', 1);
      notch.card.cover.emit('clicked', 1);
      await wait(300);
      check(notch.artwork.tint.join() === cool, 'Stale album tinted the new track');
      check(notch.media.track === '/track/1' && notch.media.playing, 'Player switch back failed');
      const get = notch.services.web.get;
      try {
        notch.services.web.get = async () =>
          JSON.stringify([
            {duration: 60, syncedLyrics: '[00:02.30]Wrong version'},
            {
              duration: 120,
              syncedLyrics:
                '[00:01.00]Listen to the night\n[00:28.30]Lights across the sea\n[01:10.00]The morning follows',
            },
          ]);
        notch.settings.set_boolean('enable-lyrics', true);
        notch.settings.set_boolean('compact-lyrics', true);
        await until(() => notch.services.lyrics.index === 1, 1600, 'Lyrics did not sync');
        await wait(400);
        check(
          notch.card.lyricLines.get_n_children() === 3 &&
            notch.card.lyricLines.get_child_at_index(1).has_style_class_name('mirai-accent'),
          'Three-line lyrics lost their active line',
        );
        this.measure(notch, 'lyrics');
        await screenshot('lyrics');
        notch.settings.set_boolean('split-lyrics', true);
        await wait(350);
        check(
          notch.card.divider.mapped &&
            notch.card.rightCol.mapped &&
            notch.card.duration.text.startsWith('-') &&
            notch.card.title.timeline &&
            notch.card.lyricLines.get_child_at_index(1).has_style_class_name('mirai-split-current'),
          'Side-by-side lyrics layout or marquee failed',
        );
        this.measure(notch, 'split-lyrics');
        await screenshot('split-lyrics');
        notch.settings.reset('split-lyrics');
        await wait(300);
        const colors = notch.content.style;
        for (const id of ['hub', 'tasks', 'shelf', 'ask']) {
          notch.open(id);
          if (id === 'shelf') await waitForTray(notch.shelf);
          else await wait(430);
          this.measure(notch, id + '-album');
          check(notch.content.style === colors, 'Album color lost in ' + id);
          await screenshot(id + '-album');
        }
        notch.close();
        await wait(450);
        check(
          notch.bar.line.text === 'Lights across the sea' && notch.bar.line.mapped,
          'Panel lyrics missing',
        );
        compact();
        await screenshot('lyric-bar');
        // Long panel lyrics scroll smoothly instead of ellipsizing inside the compact bar.
        notch.bar.lyric('A quiet world that needs no sound drifting across the evening sky', true);
        await wait(950);
        check(
          !!notch.bar.lyricTimeline &&
            notch.bar.lyricTrack.translation_x < -1 &&
            notch.bar.lyricClip.width <= 152 * notch.theme.scale_factor,
          'Panel lyric marquee did not scroll cleanly ' +
            JSON.stringify({
              tx: notch.bar.lyricTrack.translation_x,
              clipW: notch.bar.lyricClip.width,
              hasTimeline: !!notch.bar.lyricTimeline,
            }),
        );
        notch.bar.lyric('Lights across the sea', true);
        await wait(120);
        check(!notch.bar.lyricTimeline && notch.bar.lyricTrack.translation_x === 0, 'Short lyric did not stop marquee');
        notch.settings.set_string('media-art', 'planet');
        await wait(180);
        check(
          notch.bar.bannerPath.endsWith('/art-planet.png') && !!notch.bar.banner && !notch.card.small.visible,
          'Preset media artwork banner was not applied: ' + notch.bar.bannerPath,
        );
        notch.settings.reset('media-art');
        await wait(120);
        notch.bar.left.emit('clicked', 1);
        await wait(380);
        check(notch.last === 'expanded', 'Lyric click did not open player');
      } finally {
        notch.settings.reset('enable-lyrics');
        notch.settings.reset('compact-lyrics');
        notch.settings.reset('split-lyrics');
        notch.services.web.get = get;
      }
      for (const b of [notch.card.play, notch.card.next, notch.card.previous]) b.emit('clicked', 1);
      await wait(300);
      check(!notch.media.playing, 'Player did not pause');
      notch.card.seek.value = 0.75;
      await wait(420);
      check(notch.media.position === 90, 'Player did not seek');
      notch.card.play.emit('clicked', 1);
      await until(() => notch.media.playing, 1200, 'Resume failed');
      notch.player.pause();
      await until(() => !notch.media.playing, 1200, 'Auto pause failed');
      if (GLib.getenv('MIRAI_TEST_AUDIO') === '1') {
        check(notch.card.sound.mapped && notch.card.volume.reactive, 'Volume slider unavailable');
        notch.card.volume.value = 0.38;
        await wait(340);
      }
      console.log('MIRAI multiple MPRIS players, timed lyrics, playback, auto-pause and seeking passed');
      notch.close();
      return;
    }
    if (state === 'audio-muted' || state === 'audio-restored') {
      const muted = state === 'audio-muted';
      await until(
        () =>
          notch.hud?.kind === 'volume' &&
          notch.hud.detail === (muted ? 'Muted' : '64%') &&
          Math.abs(notch.card.volume.value - (muted ? 0 : 0.64)) < 0.001,
        1500,
        'Audio output state did not reach both the panel and player',
      );
      await wait(250);
      compact();
      console.log('MIRAI virtual speaker ' + state + ' passed');
      return;
    }
    if (state === 'system') {
      check(!notch.media, 'Departed player retained');
      for (const [iconName, kind] of [
        ['audio-volume-high-symbolic', 'volume'],
        ['display-brightness-symbolic', 'brightness'],
      ]) {
        const icon = new Gio.ThemedIcon({name: iconName});
        if (Main.osdWindowManager.showAll) Main.osdWindowManager.showAll(icon, null, 0.62, 1);
        else Main.osdWindowManager.show(-1, icon, null, 0.62, 1);
        await wait(350);
        check(notch.last === kind && notch.hud.level === 0.62, 'Shell OSD routing failed');
        check(!Main.osdWindowManager._osdWindows.some((w) => w.visible), 'Duplicate OSD');
      }
      Main.notify('Calendar', 'Team stand-up starts in 10 minutes');
      await wait(600);
      check(notch.last === 'notification' && notch.hud.title === 'Calendar', 'No native notification');
      const tray = Main.messageTray;
      check(tray._bannerBin.translation_y < 0, 'Duplicate notification UI');
      compact();
      await screenshot('live-notification');
      const settings = notch.settings;
      check(!notch.services.life.timers.has('release'), 'Release checks must be opt-in');
      settings.set_boolean('update-alerts', true);
      check(notch.services.life.timers.has('release'), 'Release check not scheduled');
      settings.reset('update-alerts');
      check(!notch.services.life.timers.has('release'), 'Release check still pending after opt-out');
      for (const key of ['enable-hud', 'enable-media', 'enable-shelf', 'enable-timer'])
        settings.set_boolean(key, false);
      await wait(300);
      check(
        !notch.player &&
          !notch.system &&
          notch.navigation.buttons.get('shelf').visible &&
          !notch.shelf.fileRow.visible &&
          !notch.available('expanded') &&
          Main.osdWindowManager._showOsdWindow === this.original,
        'Module toggles failed',
      );
      check(tray._bannerBin.translation_y === 0 && !actor.visible, 'Exposed native banner overlaps notch');
      tray._notification?.destroy();
      await wait(400);
      check(notch.bar.left.mapped, 'Notch did not return after native notification');
      for (const key of ['enable-hud', 'enable-media', 'enable-shelf', 'enable-timer'])
        settings.set_boolean(key, true);
      settings.set_double('notch-scale', 1.25);
      settings.set_int('corner-radius', 12);
      settings.set_int('notch-width', 260);
      await wait(500);
      check(
        notch.bar.host.width === 325 + 16 &&
          actor.y === Main.layoutManager.panelBox.height &&
          !actor.visible &&
          actor.height === 0,
        'Geometry settings failed',
      );
      for (const key of ['notch-scale', 'corner-radius', 'notch-width']) settings.reset(key);
      notch.open('timer');
      notch.pomodoro.toggle.emit('clicked', 1);
      await wait(1300);
      check(notch.pomodoro.clock.text === '24:59', 'Timer did not advance');
      console.log('MIRAI OSD, notification, settings and timer passed');
      notch.close();
      await wait(550);
      check(notch.last === 'focus' && this.clock.mapped && notch.bar.time.mapped, 'Timer displaced clock');
      compact();
      await screenshot('focus');
      notch.pomodoro.toggle.emit('clicked', 1);
      await wait(350);
      return;
    }
    if (state === 'bounds') {
      const {settings, bar} = notch;
      const st = St.Settings.get();
      const actual = this.panelHeight;
      const saved = Main.panel.height_set ? Main.panel.height : -1;
      const first = Main.panel.style;
      const originalPower = notch.power.power;
      try {
        for (const [requested, scale, style, debug] of [
          [24, 0.85, 'black', 'media'],
          [28, 1.35, 'sky-glass', 'notification'],
          [36, 1.35, 'floating', 'volume'],
          [44, 1, 'sky-deep', 'idle'],
        ]) {
          this.panelHeight = requested;
          Main.panel.height = requested;
          Main.panel.style = 'background-color: #111216;';
          settings.set_double('notch-scale', scale);
          settings.set_int('corner-radius', 16);
          settings.set_string('appearance', style);
          settings.set_string('debug-state', debug);
          await wait(480);
          check(
            Main.layoutManager.panelBox.height === requested,
            'Panel height fixture failed ' + [requested, Main.layoutManager.panelBox.height],
          );
          compact();
          check(bar.host.get_transformed_size()[1] === requested, 'Inset panel at ' + requested);
          await screenshot('panel-' + requested);
        }
        Main.panel.height = saved;
        Main.panel.style = first;
        this.panelHeight = actual;
        settings.reset('debug-state');
        settings.reset('corner-radius');
        settings.reset('notch-scale');
        settings.set_string('appearance', 'glass');
        await wait(350);
        notch.power.power = {state: 2, percent: 65, seconds: 3600};
        settings.set_string('status-ring', 'battery');
        notch.open('widgets');
        await wait(420);
        check(
          !notch.frost.visible && !notch.frost.get_effect('glass') && bar.ring.mapped,
          'Saver did not stop blur',
        );
        notch.power.power = {state: 1, percent: 65};
        notch.refresh();
        await wait(450);
        check(notch.frost.visible && notch.frost.get_effect('glass'), 'Blur did not return on AC');
        notch.close();
        settings.reset('status-ring');
        settings.reset('appearance');
        if (st.inhibit_animations && st.uninhibit_animations) {
          st.inhibit_animations();
          try {
            settings.set_string('debug-state', 'media');
            await wait(180);
            check(!notch.card.wave, 'Animation continued with reduced motion');
            compact();
          } finally {
            st.uninhibit_animations();
          }
        }
      } finally {
        Main.panel.height = saved;
        Main.panel.style = first;
        this.panelHeight = actual;
        notch.power.power = originalPower;
        for (const k of ['notch-scale', 'corner-radius', 'appearance', 'debug-state', 'status-ring'])
          settings.reset(k);
        notch.close();
      }
      await wait(500);
      compact();
      console.log(
        'MIRAI 24–44 px panels, three styles, scale limits, reduced motion and battery saver passed',
      );
      return;
    }
    if (state === 'reminders') {
      const {settings, planner, pomodoro} = notch;
      const now = new Date();
      const d = [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, '0'),
        String(now.getDate()).padStart(2, '0'),
      ].join('-');
      const task = {
        id: 'bring',
        title: 'Pack for the trip',
        date: d,
        start: '',
        end: '',
        done: false,
        color: 1,
        snooze: +now - 250,
      };
      const deliver = () => {
        planner.previous = +now - 900;
        planner.tick(now);
      };
      try {
        planner.storeTasks([task]);
        deliver();
        check(notch.hud?.detail === task.title, 'Task reminder missing');
        deliver();
        check(!notch.reminders.length, 'Duplicate reminder');
        await wait(380);
        compact();
        await screenshot('task-reminder');
        notch.bar.left.emit('clicked', 1);
        await wait(360);
        check(notch.tab === 'tasks' && notch.tasks.highlighted === task.id, 'Reminder did not open its task');
        settings.set_boolean('water-reminders', true);
        planner.nextDrink = +now - 1000;
        deliver();
        check(notch.reminders.length === 1, 'Reminder was lost during an open page');
        notch.close();
        await wait(350);
        check(notch.hud?.title === 'Water break', 'Water reminder was not delivered');
        notch.bar.right.emit('clicked', 1);
        check(
          notch.tab === 'hub' && notch.dashboard.section === 'water',
          'Water reminder opened the wrong page',
        );
        planner.nextDrink = +now - 1000;
        deliver();
        settings.set_boolean('water-reminders', false);
        notch.close();
        check(!notch.hud && !notch.reminders.length, 'Disabled water reminder was delivered');
        settings.set_int('round-length', 1);
        settings.set_boolean('auto-start-break', true);
        pomodoro.session.timer.start(GLib.get_monotonic_time() / 1000 - 26 * 60000);
        pomodoro.tick();
        await wait(320);
        check(
          pomodoro.session.phase === 'long' &&
            pomodoro.session.timer.running &&
            planner.getDaily().sessions === 1 &&
            planner.getDaily().minutes === 25,
          'Focus completion did not advance',
        );
        check(notch.hud?.title === 'Focus timer', 'Missing focus completion alert');
        notch.bar.right.emit('clicked', 1);
        check(
          notch.tab === 'hub' && notch.dashboard.section === 'timer',
          'Focus completion did not open timer',
        );
        notch.close();
        const {key} = virtualKeys();
        await key(Clutter.KEY_Caps_Lock);
        await until(() => notch.hud?.title === 'Caps Lock', 1200, 'Caps Lock not indicated');
        await wait(350);
        compact();
        await screenshot('keyboard');
        await key(Clutter.KEY_Caps_Lock);
        check(notch.hud?.detail === 'Off', 'Caps Lock toggle failed');
      } finally {
        for (const k of ['water-reminders', 'round-length', 'auto-start-break', 'tasks', 'daily-log'])
          settings.reset(k);
        notch.clearHud();
        notch.close();
      }
      await wait(400);
      console.log('MIRAI task, water, timer reminders, daily stats and Caps Lock passed');
      return;
    }
    if (state === 'assistant') {
      const {ask, settings, services} = notch;
      const keyboard = virtualKeys();
      const {key} = keyboard;
      const web = services.web;
      const credential = web.credential;
      const request = web.get;
      const calendar = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:mirai-example',
        'DTSTART:' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + 'T090000Z',
        'DURATION:PT30M',
        'SUMMARY:Weekly review',
        'RRULE:FREQ=DAILY;COUNT=3',
        'END:VEVENT',
        'END:VCALENDAR',
        '',
      ].join('\r\n');
      try {
        let calls = 0;
        web.credential = async (service) =>
          service === 'gemini'
            ? 'test-placeholder'
            : 'https://calendar.google.com/calendar/ical/example/public/basic.ics';
        web.get = async (url, cancel, opts) => {
          if (url.startsWith('https://calendar.google.com/')) return calendar;
          if (url.startsWith('https://api.met.no/'))
            return JSON.stringify({
              properties: {
                timeseries: [
                  {
                    time: new Date().toISOString(),
                    data: {
                      instant: {details: {air_temperature: 28}},
                      next_1_hours: {summary: {symbol_code: 'partlycloudy_day'}},
                    },
                  },
                ],
              },
            });
          if (url.startsWith('https://open.er-api.com/')) {
            await wait(430);
            return JSON.stringify({base_code: 'USD', rates: {IDR: 16000}});
          }
          if (
            !url.startsWith('https://generativelanguage.googleapis.com/') ||
            opts?.key !== 'test-placeholder'
          )
            throw Error('Unexpected request');
          const instruction = opts.body.systemInstruction.parts[0].text;
          const translate = instruction.startsWith('Detect the language');
          const replies = translate
            ? ['English\n', 'Sampai jumpa di stasiun ', 'jam tiga sore.']
            : ['Start on Braga Street. ', 'Walk south to the city square.'];
          calls++;
          if (calls === 2) check(opts.body.contents.length === 3, 'Lost conversation context');
          if (translate) check(opts.body.contents.length === 1, 'Translation included chat');
          for (const text of replies) {
            if (cancel.is_cancelled()) break;
            opts.event({candidates: [{content: {parts: [{text}]}}]});
            await wait(60);
          }
          return '';
        };
        await key(Clutter.KEY_Control_L, Clutter.KEY_Alt_L, Clutter.KEY_space);
        await wait(470);
        check(
          notch.tab === 'ask' && ask.actor.mapped && global.stage.key_focus === ask.input.clutter_text,
          'Ask shortcut or focus failed',
        );
        ask.input.text = '24 × 1000 =';
        await wait(460);
        check(ask.answer.text.replace(/\D/g, '') === '24000' && calls === 0, 'Local math failed');
        await screenshot('math');
        ask.input.text = '5 USD ke IDR =';
        await until(() => ask.ratesPending, 1000, 'Exchange rates were not requested');
        ask.input.text = '20 USD ke IDR =';
        await wait(450);
        check(
          ask.answer.text.endsWith(' IDR') && ask.answer.text.replace(/\D/g, '') === '320000',
          'Currencies failed',
        );
        ask.input.text = 'Where should I start a walk in Bandung?';
        await key(Clutter.KEY_Return);
        await wait(500);
        check(
          ask.answer.text.includes('Braga') && ask.previous.visible,
          'Chat streaming failed ' + ask.status.text,
        );
        const hint = ask.input.hint_actor.get_theme_node().get_foreground_color();
        const lightTheme = notch.actor.has_style_class_name('mirai-light');
        check(
          hint.alpha >= 240 &&
            (lightTheme
              ? hint.red <= 90 && hint.green <= 110 && hint.blue <= 140
              : hint.red >= 180 && hint.green >= 185 && hint.blue >= 192),
          'Theme hid input hint ' + [hint.red, hint.green, hint.blue, hint.alpha],
        );
        this.measure(notch, 'ask');
        await screenshot('ask');
        ask.input.text = 'Where can I stop for coffee?';
        ask.submit.emit('clicked', 1);
        await wait(400);
        check(calls === 2 && ask.turns.length === 4, 'Chat follow-up failed');
        await key(Clutter.KEY_Tab);
        await wait(220);
        check(
          ask.translate && ask.input.accessible_name === 'Text to translate',
          'Translate mode did not open',
        );
        this.measure(notch, 'translate-ready');
        await screenshot('translate-ready');
        ask.input.text = 'See you at the station at three.';
        await key(Clutter.KEY_Control_L, Clutter.KEY_z);
        check(!ask.input.text, 'Undo failed');
        await key(Clutter.KEY_Control_L, Clutter.KEY_Shift_L, Clutter.KEY_z);
        check(ask.input.text.startsWith('See you'), 'Redo failed');
        await key(Clutter.KEY_Return);
        await wait(450);
        check(
          calls === 3 && ask.answer.text.includes('stasiun') && ask.languages.text.startsWith('English'),
          'Translation failed',
        );
        check(
          ask.output.width > 145 && ask.inputScroll.width > 145,
          'Translation columns collapsed ' + [ask.output.width, ask.inputScroll.width],
        );
        this.measure(notch, 'translate');
        await screenshot('translate');
        await key(Clutter.KEY_Tab);
        check(!ask.input.text && ask.answer.text.includes('Braga'), 'Chat was replaced by the translation');
        const draft = 'A long unsent question. '.repeat(60);
        ask.input.text = draft;
        click(ask.switchMode.actor, 'Translate');
        check(
          ask.input.text.startsWith('See you') && ask.answer.text.includes('stasiun'),
          'Translation was not restored',
        );
        click(ask.actor, 'Clear');
        check(!ask.input.text && ask.turns.length === 4, 'Clearing Translate erased chat context');
        click(ask.switchMode.actor, 'Ask');
        check(
          ask.input.text === draft && ask.answer.text.includes('Braga'),
          'Question truncated across modes',
        );
        ask.reset();
        web.credential = async () => null;
        ask.input.text = 'Draft';
        await key(Clutter.KEY_Return);
        await wait(200);
        check(
          ask.status.text.includes('Gemini API key') && ask.input.text === 'Draft',
          'Missing-key handling failed',
        );
        await key(Clutter.KEY_Escape);
        await wait(260);
        check(!notch.grab && !actor.visible, 'Escape did not release focus');
        settings.set_boolean('enable-ask', false);
        check(!notch.shortcuts.has('mirai-ask') && !ask.input.text, 'Ask toggle did not clear the session');
        settings.reset('enable-ask');
        web.credential = async () => 'https://calendar.google.com/calendar/ical/example/public/basic.ics';
        settings.set_boolean('enable-calendar', true);
        settings.set_string('widget-left', 'weather');
        settings.set_boolean('enable-weather', true);
        await until(
          () => notch.planner.events.length === 3 && services.weather?.degrees === 28,
          3500,
          'Calendar or weather fixture failed',
        );
        notch.open('widgets');
        await wait(450);
        this.measure(notch, 'weather');
        await screenshot('weather');
        notch.close();
        settings.set_boolean('enable-weather', false);
        settings.set_boolean('enable-calendar', false);
        notch.open('widgets');
        check(
          !notch.planner.events.length &&
            notch.dashboard.tile('weather', new Date()).sub.includes('Enable weather'),
          'Disabled service data remained visible after reopening',
        );
        notch.close();
      } finally {
        for (const k of ['enable-calendar', 'enable-weather', 'widget-left', 'rates-cache', 'enable-ask'])
          settings.reset(k);
        web.get = request;
        web.credential = credential;
        notch.close();
      }
      console.log(
        'MIRAI keyboard, local math, fixture rates, streaming, translation, undo, key errors, calendar and weather passed',
      );
      return;
    }
    if (state === 'ocr') {
      const {key} = virtualKeys();
      const pointer = virtualDevice(Clutter.InputDeviceType.POINTER_DEVICE);
      const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
      const press = (down) =>
        pointer.notify_button(
          GLib.get_monotonic_time(),
          1,
          down ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED,
        );
      const label = new St.Label({
        text: 'MIRAI 2026',
        style: 'background-color: white; color: black; font-size: 52px; font-weight: bold; padding: 28px;',
        x: 420,
        y: 420,
      });
      Main.uiGroup.add_child(label);
      try {
        move(400, 400);
        await wait(500);
        const run = () => key(Clutter.KEY_Control_L, Clutter.KEY_Alt_L, Clutter.KEY_Shift_L, Clutter.KEY_t);
        await run();
        await until(() => notch.ocr.selector?.mapped, 1200, 'OCR shortcut failed');
        await key(Clutter.KEY_Escape);
        await until(() => !notch.ocr.running, 1000, 'Area cancel leaked grab');
        await run();
        await until(() => notch.ocr.selector?.mapped, 1200, 'Could not restart OCR');
        move(label.x + 4, label.y + 4);
        await wait(90);
        press(true);
        await wait(100);
        for (let i = 1; i <= 16; i++) {
          move(label.x + 4 + ((label.width - 8) * i) / 16, label.y + 4 + ((label.height - 8) * i) / 16);
          await wait(25);
        }
        press(false);
        await until(() => !notch.ocr.running, 8500, 'Offline OCR timed out');
        await wait(280);
        const read = await new Promise((resolve) =>
          St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_clip, text) => resolve(text)),
        );
        check(
          read?.includes('2026') && notch.shelf.result.text === read,
          'OCR clipboard mismatch ' + notch.hud?.detail,
        );
        check(notch.shelf.history.items.length === 0, 'History retained text without consent');
        label.hide();
        compact();
        await screenshot('ocr');
        notch.bar.left.emit('clicked', 1);
        await waitForTray(notch.shelf);
        check(notch.tab === 'shelf' && notch.shelf.preview.mapped, 'OCR preview missing');
        this.measure(notch, 'ocr-preview');
        await screenshot('ocr-preview');
        notch.settings.set_boolean('enable-shelf', false);
        await wait(450);
        check(
          !notch.shelf.window && notch.shelf.preview.mapped && notch.shelf.ocrButton.mapped,
          'Disabling files also disabled OCR',
        );
        this.measure(notch, 'ocr-only');
        notch.close();
        notch.settings.reset('enable-shelf');
        notch.settings.set_boolean('enable-ocr', false);
        check(!notch.shortcuts.has('mirai-ocr') && !notch.shelf.result.text, 'OCR remained active');
        notch.settings.reset('enable-ocr');
      } finally {
        label.destroy();
      }
      console.log('MIRAI offline OCR shortcut, cancellation, region, text and clipboard passed');
      return;
    }
    if (state === 'pages') {
      const show = async (id) => {
        notch.navigation.buttons.get(id).emit('clicked', 1);
        if (id === 'shelf') await waitForTray(notch.shelf);
        else await wait(450);
        check(notch.tab === id && actor.visible && actor.mapped, 'Missing page ' + id);
        this.measure(notch, id);
      };
      const settings = notch.settings;
      const taskRoot = notch.tasks.actor;
      await show('tasks');
      click(taskRoot, 'Add task');
      await wait(340);
      const fields = [...walk(taskRoot)].filter((n) => n instanceof St.Entry);
      check(fields.length === 4, 'Incomplete task form');
      check(global.stage.key_focus === fields[0].clutter_text, 'Task title never got the keyboard');
      fields[0].text = 'Plan the next release';
      fields[2].text = '10:00';
      fields[3].text = '09:00';
      click(taskRoot, 'Save');
      check(notch.planner.tasks.length === 0, 'Invalid time saved');
      const error = [...walk(taskRoot)].find((n) => n.has_style_class_name?.('mirai-error'));
      check(error.visible && error.text.includes('End time'), 'No feedback for invalid times');
      fields[3].text = '11:00';
      check(!error.visible, 'Old validation error remained after editing the task');
      click(taskRoot, 'Color 2');
      await wait(320);
      check(!!notch.grab, 'Missing text editing grab');
      this.measure(notch, 'task-editor');
      await screenshot('task-editor');
      click(taskRoot, 'Save');
      check(!notch.grab && notch.planner.tasks[0]?.color === 1, 'Task not saved');
      click(taskRoot, 'Add task');
      const more = [...walk(taskRoot)].filter((n) => n instanceof St.Entry);
      more[0].text = 'Schedule design review';
      click(taskRoot, 'Save');
      click(taskRoot, 'Move down');
      check(notch.planner.tasks[0].title.startsWith('Schedule'), 'Manual reorder failed');
      click(taskRoot, 'Complete task');
      check(notch.planner.tasks[0].done, 'Task tick failed');
      click(taskRoot, 'Snooze 10 minutes');
      check(notch.planner.tasks[1].snooze > Date.now(), 'Snooze failed');
      await wait(450);
      this.measure(notch, 'week');
      await screenshot('week');
      click(taskRoot, 'Month');
      await wait(450);
      this.measure(notch, 'month');
      const labels = [...walk(taskRoot)].filter((item) => item.has_style_class_name?.('mirai-weekday'));
      const dates = buttons(taskRoot).filter((item) => item.has_style_class_name('mirai-day'));
      check(
        labels.length === 7 && [28, 35, 42].includes(dates.length),
        'Month lost its dates or weekday headers',
      );
      const center = (item) => item.get_transformed_position()[0] + item.get_transformed_size()[0] / 2;
      for (const [i, label] of labels.entries())
        check(Math.abs(center(label) - center(dates[i])) < 2, 'Misaligned weekday ' + label.text);
      await screenshot('tasks');
      click(taskRoot, 'Week');
      check(!notch.tasks.month, 'Week switch failed');
      click(taskRoot, 'Edit Schedule design review');
      const edit = [...walk(taskRoot)].filter((n) => n instanceof St.Entry);
      edit[0].text = 'Review the artwork';
      click(taskRoot, 'Save');
      check(notch.planner.tasks[0].title === 'Review the artwork', 'Edit was lost');
      click(taskRoot, 'Remove task');
      check(notch.planner.tasks.length === 1, 'Removal failed');
      const hub = notch.dashboard;
      const root = hub.actor;
      await show('hub');
      check(notch.pomodoro.actor.mapped && hub.waterCard.mapped, 'Missing Hub controls');
      const [focusX, focusY] = notch.pomodoro.actor.get_transformed_position();
      const [waterX, waterY] = hub.waterCard.get_transformed_position();
      check(
        focusY === waterY &&
          focusX + notch.pomodoro.actor.width <= waterX &&
          notch.pomodoro.actor.width > hub.waterCard.width,
        'Wrong Hub card layout',
      );
      click(notch.pomodoro.actor, 'Skip');
      check(notch.pomodoro.session.phase === 'short', 'Break did not start');
      await wait(340);
      await screenshot('timer');
      click(notch.pomodoro.actor, 'Reset round');
      click(root, 'Drink 250 ml');
      await wait(370);
      check(notch.planner.getDaily().water === 250, 'Drink not logged');
      await screenshot('water');
      click(root, 'Undo drink');
      check(notch.planner.getDaily().water === 0, 'Water undo failed');
      click(root, 'Turn on water reminders');
      check(settings.get_boolean('water-reminders'), 'Water reminders did not turn on');
      settings.reset('water-reminders');
      for (let i = 0; i < 3; i++) click(root, 'Drink 250 ml');
      click(root, 'Note');
      const note = [...walk(root)].find((n) => n instanceof St.Entry);
      note.text = 'Pack the charger for tomorrow.';
      click(root, 'Save');
      const now = Date.now();
      notch.planner.events = [{title: 'Weekly review', start: now, end: now + 1800000, allDay: false}];
      hub.draw();
      await wait(450);
      check(settings.get_string('note') === 'Pack the charger for tomorrow.', 'Note not saved');
      const todayLabels = [...walk(hub.detailView)].filter(
        (n) =>
          n instanceof St.Label &&
          (n.has_style_class_name('mirai-date') ||
            n.text === 'Plan the next release' ||
            n.text === 'Weekly review'),
      );
      const left = todayLabels.map((item) => item.get_transformed_position()[0]);
      check(
        left.length >= 3 && Math.max(...left) - Math.min(...left) < 1.5,
        'Today dates and events are not left aligned ' + left,
      );
      this.measure(notch, 'today');
      await screenshot('today');
      notch.planner.events = [];
      click(root, 'Back');
      await wait(350);
      this.measure(notch, 'hub');
      await screenshot('hub');
      const prayerY = hub.prayerCard.get_transformed_position()[1];
      click(root, 'Expand Prayer');
      await wait(400);
      const prayerText = [...walk(hub.prayerCard)]
        .filter((item) => item instanceof St.Label)
        .map((item) => item.text)
        .join(' ');
      check(
        notch.planner.prayer(new Date()).next &&
          prayerText.includes('Jakarta') &&
          prayerText.includes('Asia/Jakarta') &&
          !prayerText.includes('Singapore'),
        'Wrong Prayer location ' + prayerText,
      );
      check(
        notch.tab === 'hub' &&
          hub.section === 'prayer' &&
          Math.abs(hub.prayerCard.get_transformed_position()[1] - prayerY) < 1,
        'Prayer failed to expand inline',
      );
      check(
        [...walk(hub.prayerCard)].filter((item) => item.has_style_class_name?.('mirai-prayer-time'))
          .length === 6,
        'Incomplete prayer schedule',
      );
      this.measure(notch, 'prayer');
      await screenshot('prayer');
      click(root, 'Collapse Prayer');
      check(hub.glance.visible && hub.overview.visible, 'Prayer did not collapse');
      click(root, 'Today');
      check(hub.section === 'today', 'Today summary is not actionable');
      click(root, 'Back');
      settings.set_strv('page-order', ['prayer', 'water', 'widgets', 'tasks']);
      settings.set_strv('hidden-pages', ['ask', 'water', 'shelf', 'expanded']);
      settings.set_string('widget-right', 'water');
      settings.set_string('appearance', 'glass');
      await wait(360);
      this.measure(notch, 'widgets');
      const bg = notch.frost;
      check(bg.mapped && bg.height <= actor.height - 16, 'Blur spills past corner radius');
      await screenshot('widgets');
      click(hub.glance, 'Water');
      check(notch.tab === 'hub' && hub.section === 'water', 'Legacy settings redirected widget');
      notch.navigation.step(notch.tab, 1);
      check(notch.tab === 'tasks', 'Hub must precede Calendar');
      notch.navigation.step(notch.tab, -1);
      check(notch.tab === 'hub', 'Calendar must follow Hub');
      settings.set_boolean('enable-water', false);
      click(hub.glance, 'Water');
      check(
        notch.tab === 'hub' && hub.detail === 'water' && !hub.waterCard.visible,
        'Disabled water target redirected to wrong page',
      );
      click(root, 'Back');
      settings.reset('enable-water');
      settings.reset('widget-right');
      for (const id of [
        'moon',
        'world',
        'prayer',
        'timer',
        'weather',
        'countdown',
        'battery',
        'water',
        'tasks',
      ]) {
        settings.set_string('widget-left', id);
        await until(
          () => {
            const tile = buttons(hub.glance)[0];
            return tile?.mapped && tile.width > 100;
          },
          1200,
          'Invisible widget ' + id,
        );
      }
      settings.set_string('widget-left', 'moon');
      click(hub.glance, 'Moon');
      await wait(340);
      this.measure(notch, 'moon');
      await screenshot('moon');
      click(root, 'Back');
      settings.set_boolean('enable-tasks', false);
      await show('tasks');
      check(
        notch.disabled.mapped && !taskRoot.mapped && buttons(notch.disabled)[0].mapped,
        'Disabled Calendar has no path to Preferences',
      );
      settings.reset('enable-tasks');
      settings.set_string('hover-page', 'hub');
      notch.open(undefined, false);
      check(notch.tab === 'hub', 'Preferred hover tab ignored');
      notch.close();
      settings.reset('hover-page');
      await show('expanded');
      await show('shelf');
      await show('ask');
      notch.navigation.step('ask', 1);
      check(notch.tab === 'expanded', 'Navigation did not wrap after Mirai AI');
      notch.close();
      settings.set_string('status-ring', 'water');
      settings.set_string('appearance', 'floating');
      settings.set_boolean('show-clock', false);
      await wait(460);
      check(
        !this.clock.mapped && notch.bar.calendar.mapped && notch.bar.ring.mapped,
        'Compact preferences failed',
      );
      compact();
      await screenshot('floating');
      for (const key of [
        'show-clock',
        'status-ring',
        'appearance',
        'page-order',
        'hidden-pages',
        'widget-left',
        'widget-right',
        'manual-order',
        'tasks',
        'daily-log',
        'note',
      ])
        settings.reset(key);
      await wait(380);
      check(this.clock.mapped && !notch.bar.calendar.visible, 'Clock toggle did not restore native label');
      console.log(
        'MIRAI fixed navigation, geometry, tasks, week/month, Today, focus, water, Prayer and nine widgets passed',
      );
      return;
    }
    if (state === 'limits') {
      const {settings, planner, ask, shelf, card, services, tasks} = notch;
      const long = 'This entry uses several words to check line wrapping and scroll behaviour. '.repeat(24);
      const oldMedia = notch.media;
      const oldLyrics = services.lyrics;
      const oldSplit = settings.get_boolean('split-lyrics');
      try {
        notch.media = {...notch.demo, title: long, track: '/limits'};
        services.lyrics = {
          index: 0,
          status: '',
          lines: [0, 1, 2].map((time) => ({time, text: long.slice(0, 200)})),
        };
        notch.open('expanded');
        await wait(480);
        this.measure(notch, 'long-media');
        check(
          card.lyricLines.get_n_children() === 3 && card.lyricLines.height < 90,
          'Long lyrics hid a line',
        );
        card.lyricButton.emit('clicked', 1);
        await wait(350);
        check(card.lyricLines.height > 100 && card.wrapLyrics, 'Full lyrics unavailable');
        this.measure(notch, 'wrapped-media');
        card.lyricButton.emit('clicked', 1);
        // Long wrapped lines in the side-by-side pane must scroll inside a
        // bounded viewport instead of stretching the player below its header.
        settings.set_boolean('split-lyrics', true);
        services.lyrics = {
          index: 1,
          status: '',
          lines: [0, 1, 2].map((time) => ({time, text: long.slice(0, 200)})),
        };
        notch.open('expanded');
        await wait(450);
        this.measure(notch, 'long-split-media');
        check(
          card.lyricBox.height <= 158.5 &&
            card.actor.height < 300 &&
            card.lyricLines.height > card.lyricBox.height,
          'Split lyrics escaped their viewport ' +
            JSON.stringify({panel: card.actor.height, viewport: card.lyricBox.height, content: card.lyricLines.height}),
        );
        await screenshot('long-split-lyrics');
        settings.set_boolean('split-lyrics', oldSplit);
        notch.media = oldMedia;
        services.lyrics = oldLyrics;
        settings.set_int('water-goal', 6000);
        settings.set_int('glass-size', 1000);
        settings.set_int('focus-minutes', 120);
        settings.set_int('round-length', 12);
        settings.set_string('note', long);
        planner.logActivity(15000, 120);
        notch.open('hub');
        await wait(440);
        this.measure(notch, 'full-hub');
        check(notch.pomodoro.clock.text === '120:00', 'Maximum timer duration missing');
        notch.open('today');
        await wait(430);
        this.measure(notch, 'long-today');
        const todayList = notch.dashboard.detailView.get_last_child();
        check(
          todayList instanceof St.ScrollView && todayList.vadjustment.upper > todayList.vadjustment.page_size,
          'Note did not scroll',
        );
        const date = '2026-11-01';
        planner.storeTasks(
          Array.from({length: 15}, (_, i) => ({
            id: String(i),
            title: long.slice(0, 200),
            date,
            start: '12:00',
            end: '13:00',
            done: false,
            color: 2,
          })),
        );
        notch.open('tasks');
        tasks.open(date);
        click(tasks.actor, 'Month');
        await wait(450);
        this.measure(notch, 'full-calendar');
        const list = tasks.actor.get_last_child();
        check(
          list instanceof St.ScrollView &&
            list.vadjustment.upper > list.vadjustment.page_size &&
            !list.overlay_scrollbars,
          'Calendar list cannot scroll',
        );
        check(
          buttons(tasks.actor).filter((b) => b.has_style_class_name('mirai-day')).length === 42,
          'Six-week month lost dates',
        );
        await screenshot('full-calendar');
        click(tasks.actor, 'Week');
        click(tasks.actor, 'Jump to today');
        notch.open('ask');
        ask.input.text = long;
        ask.result(long, 'Long answer');
        await wait(460);
        this.measure(notch, 'long-answer');
        check(
          ask.output.vadjustment.upper > ask.output.vadjustment.page_size && ask.submit.mapped,
          'Long answer did not scroll',
        );
        ask.reset();
        shelf.recognized(long);
        for (const scale of [0.85, 1, 1.35]) {
          settings.set_double('notch-scale', scale);
          notch.open('shelf');
          await waitForTray(shelf);
          this.measure(notch, 'full-shelf-' + scale);
        }
        settings.set_string('appearance', 'classic');
        await wait(300);
        check(!shelf.frost.visible && !shelf.frost.get_effect('glass'), 'Classic left a blur behind GTK');
        settings.set_string('appearance', 'glass');
        await wait(300);
        check(shelf.frost.visible && !!shelf.frost.get_effect('glass'), 'GTK blur did not return');
      } finally {
        notch.close();
        shelf.recognized('');
        notch.media = oldMedia;
        services.lyrics = oldLyrics;
        for (const key of [
          'tasks',
          'daily-log',
          'note',
          'water-goal',
          'glass-size',
          'focus-minutes',
          'round-length',
          'notch-scale',
          'appearance',
          'split-lyrics',
        ])
          settings.reset(key);
      }
      await wait(360);
      console.log('MIRAI dense content, six-week Calendar, scrollable fields and scaled GTK geometry passed');
      return;
    }
    if (state === 'benchmark') {
      await this.benchmark(notch);
      return;
    }
    check(notch.last === state, 'Expected ' + state + ', saw ' + notch.last);
    const expanded = state === 'expanded' || state === 'shelf';
    if (!expanded) compact();
    const [x, y] = expanded ? actor.get_transformed_position() : [actor.x, actor.y];
    const [width, height] = expanded ? actor.get_transformed_size() : [actor.width * actor.scale_x, 0];
    const m = Main.layoutManager.primaryMonitor;
    check(
      Math.abs(x + width / 2 - m.x - m.width / 2) < 1.1 && (!expanded || height >= 8) && y >= m.y,
      'Bad bounds',
    );
    const [barX, barY] = notch.bar.host.get_transformed_position();
    const [barW, barH] = notch.bar.host.get_transformed_size();
    const [cx] = this.clock.get_transformed_position();
    const [cw] = this.clock.get_transformed_size();
    check(
      this.clock.mapped && notch.bar.host.contains(this.date) && this.clock === this.date.label_actor,
      'Original date control missing',
    );
    check(
      Math.abs(cx + cw / 2 - x - width / 2) < 2 &&
        barY === m.y &&
        y === barY + barH &&
        Math.abs(barX + barW / 2 - x - width / 2) < 1 &&
        Math.abs(barW - width - 16 * notch.theme.scale_factor) < 1,
      'Notch not aligned ' + JSON.stringify({barX, barY, barW, barH, cx, cw, x, y, width, height}),
    );
    const target =
      state === 'media'
        ? notch.card.small
        : state === 'expanded'
          ? notch.card.actor
          : state === 'shelf'
            ? notch.shelf.actor
            : state === 'idle'
              ? notch.bar.host
              : notch.bar.hudBox;
    check(target.mapped && target.height > 0 && target.width > 0, 'Unallocated ' + state);
    if (state === 'shelf') await waitForTray(notch.shelf);
    if (expanded) this.measure(notch, state);
    await screenshot(state);
    console.log('MIRAI ' + state + ' ' + JSON.stringify({x, y, width, height}));
  }

  async benchmark(notch) {
    const results = {};
    for (const mode of ['surface', 'blur']) {
      const frames = [];
      notch.settings.set_string('appearance', mode === 'blur' ? 'glass' : 'classic');
      const id = global.stage.connect('after-paint', () => frames.push(GLib.get_monotonic_time() / 1000));
      try {
        for (const state of ['expanded', 'idle', 'expanded', 'idle', 'expanded', 'idle']) {
          notch.settings.set_string('debug-state', state);
          await wait(300);
        }
      } finally {
        global.stage.disconnect(id);
        notch.settings.reset('appearance');
      }
      const gaps = frames
        .slice(1)
        .map((f, i) => f - frames[i])
        .sort((a, b) => a - b);
      check(gaps.length > 20, 'Insufficient frame samples');
      results[mode] = {
        samples: gaps.length,
        medianMs: gaps[Math.floor(gaps.length / 2)],
        p95Ms: gaps[Math.floor(gaps.length * 0.95)],
        over25ms: gaps.filter((g) => g > 25).length,
      };
    }
    report('timings.json', JSON.stringify(results, null, 2));
  }

  disable() {
    GLib.Source.remove(this.poll);
  }
}
