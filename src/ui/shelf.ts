import {clientType, column, launchTray, motionAllowed} from './compat';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import {frostLayer, setFrost} from './frost';
import Gio from 'gi://Gio';
import {TrayChannel} from '../core/channel';
import Meta from 'gi://Meta';
import St from 'gi://St';
import {Lifetime} from '../core/lifetime';
import {mergeFiles, validText, type SurfaceTone, type TrayMessage} from '../core/files';
import {fallbackTint, paint} from '../core/surface';
import {ClipboardHistory} from '../core/clipboard';
import {action, listButton, icon, label, copy, iconButton, row, scrollable, space, stack} from './widgets';

export class QuickShelf {
  readonly actor = new St.BoxLayout({...column, style_class: 'mirai-shelf-content'});
  private life = new Lifetime();
  private tray?: Lifetime;
  private channel?: TrayChannel;
  private history = new ClipboardHistory(() => this.updateTray('history'));
  private window?: Meta.Window;
  private files: string[] = [];
  private texts: string[] = [];
  private surface = paint(fallbackTint, false, 'sky-solid').bottom;
  private glass = false;
  private tone: SurfaceTone = 'light';
  private frost?: St.Widget;
  private backdrop?: St.Widget;
  private revealed = false;
  private fileLabel = label('File tray', 'mirai-title');
  private fileRow = listButton(
    'Open file shelf',
    () => {
      if (this.window) this.window.activate(global.get_current_time());
      else this.open();
    },
    row(this.fileLabel, space()),
    'mirai-file',
  );
  private ocrButton;
  private ocrHelp = label('Select an area of the screen to copy its text.', 'mirai-muted', true);
  private preview = stack();
  private result = label('', 'mirai-answer', true);
  private ocrNotice = stack('mirai-card');
  private ocrNoticeText = label('', 'mirai-error', true);
  private rect = {x: 0, y: 0, width: 0};
  private visible = false;
  private wantHistory = false;
  private viewingHistory = false;

  get inHistory() {
    return this.visible && this.viewingHistory;
  }

  constructor(
    private settings: Gio.Settings,
    private path: string,
    ocr: () => void,
    private close: () => void,
    private resize: () => void,
    private onJoin: (joined: boolean) => void = () => {},
  ) {
    this.ocrButton = listButton(
      'Smart OCR',
      ocr,
      row(icon('camera-photo-symbolic', 15), label('Smart OCR')),
      'mirai-chip',
    );
    this.ocrButton.x_expand = false;
    this.fileLabel.x_expand = true;
    this.fileRow.x_expand = true;
    this.ocrHelp.x_expand = true;
    this.actor.add_child(row(this.fileRow, this.ocrHelp, this.ocrButton));
    const body = stack();
    body.add_child(this.result);
    const preview = scrollable(body, 36);
    // Keep the frame outside the clipped child on Mutter 46.
    const frame = stack('mirai-answer-body mirai-ocr');
    frame.add_child(preview);
    this.preview.add_child(
      row(
        label('Copied from your screen'),
        space(),
        iconButton('Copy text again', 'edit-copy-symbolic', () => copy(this.result.text)),
        iconButton('Forget text', 'window-close-symbolic', () => this.recognized('')),
      ),
    );
    this.preview.add_child(frame);
    this.preview.hide();
    this.actor.add_child(this.preview);
    this.ocrNoticeText.x_expand = true;
    this.ocrNotice.add_child(
      row(
        this.ocrNoticeText,
        action('Retry OCR', ocr, 'mirai-chip'),
        iconButton('Dismiss OCR error', 'window-close-symbolic', () => this.ocrError('')),
      ),
    );
    this.ocrNotice.hide();
    this.actor.add_child(this.ocrNotice);
    this.configure();
  }

  recognized(text: string) {
    if (!this.ocrButton.visible) return;
    if (text) this.ocrNotice.hide();
    this.result.text = text;
    this.preview.visible = !!text;
    if (this.visible) this.resize();
  }

  ocrError(message: string) {
    if (!this.ocrButton.visible) return;
    this.ocrNoticeText.text = message;
    this.ocrNotice.visible = !!message;
    if (this.visible) this.resize();
  }

  configure() {
    this.fileRow.visible = this.settings.get_boolean('enable-shelf');
    this.ocrButton.visible = this.settings.get_boolean('enable-ocr');
    this.ocrHelp.visible = !this.fileRow.visible;
    if (!this.ocrButton.visible) {
      this.result.text = '';
      this.preview.hide();
      this.ocrNoticeText.text = '';
      this.ocrNotice.hide();
    }
    this.history.configure(
      this.fileRow.visible && this.settings.get_boolean('enable-clipboard'),
      this.settings.get_int('history-size'),
    );
    if (!this.fileRow.visible) {
      this.closeTray();
      this.files = [];
      this.texts = [];
      this.fileLabel.text = 'File tray';
    } else this.updateTray('history');
  }

  setSurface(color: string, glass: boolean, tone: SurfaceTone = 'dark') {
    this.glass = glass;
    const changed = this.surface !== color || this.tone !== tone;
    this.tone = tone;
    if (this.frost) setFrost(this.frost, glass, false, tone === 'light');
    if (!changed) return;
    this.surface = color;
    this.updateTray('surface');
  }

  get joined() {
    return this.revealed && !!this.window;
  }

  // GTK needs its own input surface for real file drops. Only the background
  // sits in the compositor, under the specific window owned by this tray.
  private attachFrost(actor: Meta.WindowActor, tray: Lifetime) {
    if (actor.get_parent() !== global.window_group || this.frost) return;
    const backdrop = (this.backdrop = new St.Widget({
      name: 'mirai-tray-backdrop',
      layout_manager: new Clutter.BinLayout(),
      reactive: false,
      opacity: motionAllowed() ? 0 : 255,
    }));
    const layer = (this.frost = frostLayer());
    backdrop.add_child(layer);
    backdrop.add_constraint(
      new Clutter.BindConstraint({source: actor, coordinate: Clutter.BindCoordinate.ALL}),
    );
    actor.bind_property('visible', backdrop, 'visible', GObject.BindingFlags.SYNC_CREATE);
    global.window_group.insert_child_below(backdrop, actor);
    setFrost(layer, this.glass, false, this.tone === 'light');
    tray.own(() => {
      this.frost = undefined;
      this.backdrop = undefined;
      backdrop.destroy();
    });
    // Mutter reorders managed actors after drops and focus changes. Our
    // non-window layer must stay immediately below its translucent client.
    tray.signal(
      global.display,
      global.display.connect_after('restacked', () => {
        const group = global.window_group;
        if (group.get_children().includes(actor) && actor.get_previous_sibling() !== backdrop)
          group.set_child_below_sibling(backdrop, actor);
      }),
    );
  }

  openHistory() {
    if (!this.history.enabled) return;
    this.wantHistory = true;
    this.viewingHistory = true;
    if (this.channel) this.updateTray('history');
  }

  private updateTray(kind: 'full' | 'surface' | 'history' = 'full') {
    if (!this.channel) return;
    if (kind === 'surface') {
      this.channel.send({surface: this.surface, tone: this.tone});
      return;
    }
    const showHistory = this.wantHistory;
    this.wantHistory = false;
    if (kind === 'history') {
      this.channel.send({
        enabled: this.history.enabled,
        history: this.history.ordered,
        pinned: this.history.pinned,
        paused: this.history.paused,
        showHistory,
      });
      return;
    }
    this.channel.send({
      surface: this.surface,
      tone: this.tone,
      files: this.files,
      texts: this.texts,
      enabled: this.history.enabled,
      history: this.history.ordered,
      pinned: this.history.pinned,
      paused: this.history.paused,
      showHistory,
    });
  }

  private receive(message: TrayMessage) {
    if ('close' in message) this.close();
    else if ('files' in message) {
      this.files = mergeFiles([], message.files);
      this.texts = [...new Set(message.texts.filter(validText))].slice(0, 32);
      const count = this.files.length + this.texts.length;
      this.fileLabel.text = count ? 'File tray  ·  ' + count : 'File tray';
    } else if ('copy' in message && validText(message.copy)) copy(message.copy);
    else if ('pin' in message && validText(message.pin)) this.history.togglePin(message.pin);
    else if ('pause' in message) this.history.setPaused(!!message.pause);
    else if ('view' in message) this.viewingHistory = message.view === 'history';
    else if ('clear' in message) this.history.clear();
    else if ('remove' in message) this.history.clear(message.remove);
  }

  place(visible: boolean, x: number, y: number, width: number) {
    const resized = !!this.tray && Math.abs(width - this.rect.width) > 2;
    this.rect = {x, y, width};
    this.visible = visible;
    this.life.cancel('open');
    if (!visible || resized) this.closeTray();
    if (visible && this.fileRow.visible) {
      if (this.window) this.window.move_frame(false, x, y);
      else if (!this.tray) this.open();
    }
  }

  private open() {
    if (!this.visible || !this.fileRow.visible || this.tray) return;
    const tray = (this.tray = new Lifetime());
    try {
      const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
      const channel = (this.channel = new TrayChannel(tray, (line) => {
        if (line === null) {
          this.closeTray();
          return;
        }
        this.receive(JSON.parse(line));
      }));
      launcher.setenv('MIRAI_CHANNEL', channel.name, true);
      launcher.setenv('MIRAI_TRAY_WIDTH', String(this.rect.width), true);
      const {client, process, exclude} = launchTray(launcher, ['gjs', '-m', this.path + '/tray.js']);
      channel.attach(process);
      this.updateTray();
      // A client finalized before its process exits can unmanage its window
      // during a GC sweep in Mutter 46. Keep both together until disconnect.
      const owner = {client, process};
      process.wait_async(null, (_proc, result) => {
        try {
          owner.process.wait_finish(result);
        } catch {
          /* Ignore wait errors after teardown. */
        }
        if (!tray.closed && this.tray === tray) this.closeTray();
      });
      const wm = global.window_manager;
      tray.signal(
        wm,
        wm.connect('map', (_wm, actor: Meta.WindowActor) => {
          const win = actor.get_meta_window();
          // X11 also maps drag icons and tooltips belonging to this PID.
          // Only the managed shelf may be positioned or raised.
          if (
            !win ||
            win.is_override_redirect() ||
            win.get_window_type() !== Meta.WindowType.NORMAL ||
            win.get_client_type() !== clientType ||
            !client.owns_window(win)
          )
            return;
          this.window = win;
          exclude(win);
          win.make_above();
          win.move_frame(false, this.rect.x, this.rect.y);
          this.attachFrost(actor, tray);
          // Replace Shell's bottom-up window pop-in with a smooth glide down from the header.
          tray.after('reveal', 0, () => {
            if (tray.closed || this.window !== win) return;
            this.revealed = true;
            this.onJoin(true);
            actor.remove_all_transitions();
            actor.set_pivot_point(0.5, 0);
            actor.set_scale(1, 1);
            const backdrop = this.backdrop;
            backdrop?.remove_all_transitions();
            if (motionAllowed()) {
              for (const item of backdrop ? [actor, backdrop] : [actor]) {
                item.opacity = 0;
                item.translation_y = -10;
                item.ease({
                  opacity: 255,
                  duration: 165,
                  mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
                item.ease({
                  translationY: 0,
                  duration: 195,
                  mode: Clutter.AnimationMode.EASE_OUT_QUINT,
                });
              }
            } else {
              actor.opacity = 255;
              actor.translation_y = 0;
              if (backdrop) {
                backdrop.opacity = 255;
                backdrop.translation_y = 0;
              }
            }
          });
        }),
      );
    } catch (e) {
      this.closeTray();
      this.fileLabel.text = 'Reopen file shelf';
      console.error(e);
    }
  }

  private closeTray() {
    const hadJoin = this.revealed;
    this.revealed = false;
    this.viewingHistory = false;
    const compositor = this.window?.get_compositor_private() as Clutter.Actor | null | undefined;
    if (compositor) {
      compositor.remove_all_transitions();
      compositor.opacity = 0;
    }
    this.tray?.close();
    this.channel = undefined;
    this.tray = undefined;
    this.window = undefined;
    if (hadJoin) this.onJoin(false);
  }

  destroy() {
    this.life.close();
    this.closeTray();
    this.files = [];
    this.texts = [];
    this.history.destroy();
    this.actor.destroy();
  }
}
