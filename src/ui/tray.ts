// Only this client imports GTK. The owning Shell extension retains the data.
import Gtk from 'gi://Gtk?version=4.0';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import {address} from '../core/channel';
import {drawerWidth, fallbackTint, paint, trayHeight} from '../core/surface';
import {
  filterHistoryResult,
  mergeFiles,
  remember,
  removeFile,
  selectFiles,
  validText,
  type ClipboardData,
  type ShelfData,
  type SurfaceTone,
  type TrayMessage,
  type TrayUpdate,
} from '../core/files';

const channel = GLib.getenv('MIRAI_CHANNEL');
if (!channel) throw new Error('Mirai Shelf must be opened from the extension.');
const connection = new Gio.SocketClient().connect(address(channel), null);
const input = new Gio.DataInputStream({base_stream: connection.get_input_stream()});
const line = input.read_line_utf8(null)[0];
if (line === null) throw new Error('Mirai closed the Shelf connection.');
const initial = JSON.parse(line) as ShelfData & ClipboardData;
let files = mergeFiles([], initial.files);
let {texts, history, enabled} = initial;
let pinned = new Set<string>(initial.pinned ?? []);
let paused = !!initial.paused;
let showingHistory = Boolean(initial.showHistory && enabled);
let searchQuery = '';
let searchTimer = 0;
let copiedUntil = 0;
let copiedTimer = 0;
let copiedText = 'Copied';
let lastReportedView: 'shelf' | 'history' | undefined;
let selected = new Set<string>();
let anchor = '';

function flashCopied(text = 'Copied') {
  copiedText = text;
  copiedUntil = Date.now() + 1800;
  caption.label = text;
  if (copiedTimer) GLib.Source.remove(copiedTimer);
  copiedTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1850, () => {
    copiedTimer = 0;
    copiedUntil = 0;
    draw();
    return GLib.SOURCE_REMOVE;
  });
}

function clearSearchTimer() {
  if (searchTimer) {
    GLib.Source.remove(searchTimer);
    searchTimer = 0;
  }
}

Gtk.init();
const loop = new GLib.MainLoop(null, false);
const width = Number(GLib.getenv('MIRAI_TRAY_WIDTH') ?? drawerWidth);
const win = new Gtk.Window({
  title: 'File shelf',
  decorated: false,
  resizable: false,
  default_width: width,
  default_height: trayHeight,
});
const css = new Gtk.CssProvider();
let surfaceKey: string | undefined;
function theme(color = paint(fallbackTint, true).bottom, tone: SurfaceTone = 'dark') {
  const key = color + '|' + tone;
  if (key === surfaceKey) return;
  surfaceKey = key;
  if (tone === 'light') {
    css.load_from_string(`
      window { background: transparent; color: #0c1d36; }
      .tray { background: ${color}; border-radius: 0 0 16px 16px; padding: 5px 16px 14px; }
      .tray:drop(active) { box-shadow: inset 0 0 0 1px #1760bd; }
      .file, .drop-zone, entry {
        background: rgba(255,255,255,0.68);
        border: 1px solid rgba(18,60,120,0.15);
        border-radius: 10px;
        padding: 2px 6px;
      }
      .file:hover, button:hover { background: rgba(18,84,168,0.11); }
      .file.selected, button:checked { background: rgba(23,96,189,0.18); color: #0b3c7d; }
      button { color: #163760; font-size: 12px; min-height: 22px; min-width: 20px; padding: 4px 6px; border-radius: 8px; }
      .file { padding: 1px 6px; }
      .file button { padding: 3px 6px; }
      button:disabled { color: #4f6c91; }
      entry { color: #0c1d36; padding: 4px 10px; font-size: 13px; }
      entry:focus-within { border-color: #1760bd; }
      .caption, entry placeholder, entry text placeholder { color: #1f395c; font-size: 12px; opacity: 1; }
      .drop-zone { border: 1px dashed rgba(18,60,120,0.28); padding: 8px 12px; }
    `);
    return;
  }
  if (tone === 'sky-deep') {
    css.load_from_string(`
      window { background: transparent; color: #f4f8ff; }
      .tray { background: ${color}; border-radius: 0 0 16px 16px; padding: 5px 16px 14px; }
      .tray:drop(active) { box-shadow: inset 0 0 0 1px #dbeaff; }
      .file, .drop-zone, entry {
        background: rgba(255,255,255,0.12);
        border: 1px solid rgba(255,255,255,0.22);
        border-radius: 10px;
        padding: 2px 6px;
      }
      .file:hover, button:hover { background: rgba(255,255,255,0.18); }
      .file.selected, button:checked { background: rgba(255,255,255,0.26); color: #ffffff; }
      button { color: #e8f2ff; font-size: 12px; min-height: 22px; min-width: 20px; padding: 4px 6px; border-radius: 8px; }
      .file { padding: 1px 6px; }
      .file button { padding: 3px 6px; }
      button:disabled { color: #c7ddff; }
      entry { color: #ffffff; padding: 4px 10px; font-size: 13px; }
      entry:focus-within { border-color: #ffffff; }
      .caption, entry placeholder, entry text placeholder { color: #e2eeff; font-size: 12px; opacity: 1; }
      .drop-zone { border: 1px dashed rgba(255,255,255,0.34); padding: 8px 12px; }
    `);
    return;
  }
  css.load_from_string(`
    window { background: transparent; color: #f4f6fb; }
    .tray { background: ${color}; border-radius: 0 0 16px 16px; padding: 5px 16px 14px; }
    .tray:drop(active) { box-shadow: inset 0 0 0 1px #b6cdff; }
    .file, .drop-zone, entry {
      background: rgba(255,255,255,0.06);
      border: 1px solid rgba(255,255,255,0.09);
      border-radius: 10px;
      padding: 2px 6px;
    }
    .file:hover, button:hover { background: rgba(255,255,255,0.10); }
    .file.selected, button:checked { background: rgba(182,205,255,0.18); color: #e2ebff; }
    button { color: #d4e2ff; font-size: 12px; min-height: 22px; min-width: 20px; padding: 4px 6px; border-radius: 8px; }
    .file { padding: 1px 6px; }
    .file button { padding: 3px 6px; }
    button:disabled { color: #939cae; }
    entry { color: #f4f6fb; padding: 4px 10px; font-size: 13px; }
    entry:focus-within { border-color: #b6cdff; }
    .caption, entry placeholder, entry text placeholder { color: #c5cdd9; font-size: 12px; opacity: 1; }
    .drop-zone { border: 1px dashed rgba(255,255,255,0.2); padding: 8px 12px; }
  `);
}
theme(initial.surface, initial.tone);
Gtk.StyleContext.add_provider_for_display(win.get_display(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 8, css_classes: ['tray']});
win.set_child(box);
const head = new Gtk.Box({spacing: 5});
const caption = new Gtk.Label({
  hexpand: true,
  xalign: 0,
  css_classes: ['caption'],
  ellipsize: Pango.EllipsizeMode.END,
});
const switcher = new Gtk.Button({css_classes: ['flat']});
const pauseBtn = new Gtk.ToggleButton({
  icon_name: 'media-playback-pause-symbolic',
  tooltip_text: 'Pause clipboard capture',
  css_classes: ['flat'],
  active: paused,
  visible: false,
});
const multi = new Gtk.ToggleButton({label: 'Select', css_classes: ['flat']});
const clear = new Gtk.Button({label: 'Clear', css_classes: ['flat']});
const undoClear = new Gtk.Button({label: 'Undo', css_classes: ['flat'], visible: false});
let clearedState: {files: string[]; texts: string[]} | undefined;
let undoTimer = 0;
function clearUndo() {
  if (undoTimer) {
    GLib.Source.remove(undoTimer);
    undoTimer = 0;
  }
  clearedState = undefined;
  undoClear.visible = false;
}
for (const item of [caption, undoClear, pauseBtn, switcher, multi, clear]) head.append(item);
box.append(head);
const list = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 4});
const scroll = new Gtk.ScrolledWindow({
  child: list,
  vexpand: true,
  hscrollbar_policy: Gtk.PolicyType.NEVER,
  overlay_scrolling: true,
});
box.append(scroll);
const add = new Gtk.Box({spacing: 5});
const editor = new Gtk.Entry({placeholder_text: 'Type or paste text', hexpand: true, max_length: 16384});
const save = new Gtk.Button({
  icon_name: 'list-add-symbolic',
  tooltip_text: 'Add text card',
  css_classes: ['flat'],
});
add.append(editor);
add.append(save);
box.append(add);
const search = new Gtk.Entry({
  placeholder_text: 'Search history or /regex/…',
  hexpand: true,
  visible: false,
  max_length: 120,
});
box.append(search);

const writeCancel = new Gio.Cancellable();
const pendingWrites: Uint8Array[] = [];
let writing = false;
let closing = false;
function flushWrites() {
  if (writing || !pendingWrites.length) return;
  const bytes = pendingWrites.shift()!;
  writing = true;
  connection
    .get_output_stream()
    .write_all_async(bytes, GLib.PRIORITY_DEFAULT, writeCancel, (stream, result) => {
      writing = false;
      try {
        stream!.write_all_finish(result);
      } catch {
        if (!closing) loop.quit();
        return;
      }
      if (pendingWrites.length) flushWrites();
      else if (closing) loop.quit();
    });
}
function send(message: TrayMessage) {
  pendingWrites.push(new TextEncoder().encode(JSON.stringify(message) + '\n'));
  flushWrites();
}

function resetSelection() {
  selected.clear();
  anchor = '';
  multi.active = false;
}

function update() {
  send({files, texts});
  draw();
}

function showText(text: string) {
  if (!validText(text)) {
    caption.label = 'Plain text up to 16 KB';
    return false;
  }
  if (texts.length >= 32 && !texts.includes(text)) {
    caption.label = '32 text cards · Shelf full';
    return false;
  }
  texts = remember(texts, text, 32);
  showingHistory = false;
  update();
  return true;
}

function draw() {
  const viewName = showingHistory ? 'history' : 'shelf';
  if (viewName !== lastReportedView) {
    lastReportedView = viewName;
    send({view: viewName});
  }
  switcher.visible = enabled;
  switcher.label = showingHistory ? 'Shelf' : 'Clipboard';
  pauseBtn.visible = enabled && showingHistory;
  if (pauseBtn.active !== paused) pauseBtn.active = paused;
  pauseBtn.tooltip_text = paused ? 'Resume clipboard capture' : 'Pause clipboard capture';
  search.visible = enabled && showingHistory;
  multi.visible = !showingHistory;
  multi.sensitive = files.length > 0;
  add.visible = !showingHistory;
  clear.label = selected.size ? 'Remove (' + selected.size + ')' : 'Clear';
  const unpinnedCount = history.filter((item) => !pinned.has(item)).length;
  clear.sensitive = (showingHistory ? unpinnedCount : texts.length + files.length) > 0;
  const filtered = showingHistory
    ? filterHistoryResult(history, searchQuery)
    : {items: [] as string[], invalidRegex: false};
  const filteredHistory = filtered.items;
  const hasQuery = !!searchQuery.trim();
  caption.label =
    Date.now() < copiedUntil
      ? copiedText
      : showingHistory
        ? filtered.invalidRegex
          ? 'Invalid regex · ' + filteredHistory.length + '/' + history.length
          : paused && hasQuery
            ? 'Paused · ' + filteredHistory.length + '/' + history.length
            : paused
              ? 'Paused · ' + history.length
              : hasQuery
                ? 'Matches · ' + filteredHistory.length + '/' + history.length
                : 'Recent text · ' + history.length
        : selected.size
          ? 'Drag to copy'
          : files.length
            ? files.length + (files.length === 1 ? ' file' : ' files') + ' · Drag to copy'
            : 'Drop files or text';
  while (list.get_first_child()) list.remove(list.get_first_child()!);
  const items = showingHistory ? filteredHistory : texts;
  if (!items.length && (showingHistory || !files.length)) {
    const zone = new Gtk.Box({spacing: 10, css_classes: ['drop-zone'], vexpand: true});
    zone.append(
      new Gtk.Image({
        icon_name: showingHistory ? 'edit-paste-symbolic' : 'folder-drag-accept-symbolic',
        pixel_size: 22,
      }),
    );
    zone.append(
      new Gtk.Label({
        label: showingHistory
          ? searchQuery.trim()
            ? 'No matching clipboard entries'
            : paused
              ? 'Clipboard capture is paused'
              : 'Copied text will appear here'
          : 'Files stay in their original locations',
        xalign: 0,
        css_classes: ['caption'],
        ellipsize: Pango.EllipsizeMode.END,
      }),
    );
    list.append(zone);
  }
  if (!showingHistory) for (const uri of files) card(uri, true);
  for (const text of items) card(text, false);
}

function card(value: string, file: boolean) {
  const local = file ? Gio.File.new_for_uri(value) : undefined;
  const row = new Gtk.Box({spacing: 6, css_classes: ['file']});
  if ((file && selected.has(value)) || (!file && showingHistory && pinned.has(value)))
    row.add_css_class('selected');
  const label = new Gtk.Label({
    label: local?.get_basename() ?? value.replace(/\s+/g, ' '),
    hexpand: true,
    xalign: 0,
    ellipsize: Pango.EllipsizeMode.MIDDLE,
    max_width_chars: 24,
    tooltip_text: local?.get_parse_name() ?? value.slice(0, 320),
  });
  const remove = new Gtk.Button({
    icon_name: 'window-close-symbolic',
    tooltip_text: showingHistory ? 'Remove from history' : 'Remove from shelf',
    css_classes: ['flat'],
  });
  remove.connect('clicked', () => {
    if (showingHistory) {
      send({remove: value});
      return;
    }
    if (file) {
      files = removeFile(files, value);
      selected.delete(value);
      if (!files.length) resetSelection();
    } else texts = texts.filter((t) => t !== value);
    update();
  });
  const button = new Gtk.Button({
    css_classes: ['flat'],
    hexpand: true,
    tooltip_text: file ? 'Click to select · Double-click to open' : 'Copy text',
  });
  const contents = new Gtk.Box({spacing: 7});
  const icon = file
    ? selected.has(value)
      ? 'object-select-symbolic'
      : 'text-x-generic-symbolic'
    : showingHistory && pinned.has(value)
      ? 'view-pin-symbolic'
      : 'edit-copy-symbolic';
  contents.append(Gtk.Image.new_from_icon_name(icon));
  contents.append(label);
  button.child = contents;
  row.append(button);
  if (file) {
    const openBtn = new Gtk.Button({
      icon_name: 'document-open-symbolic',
      tooltip_text: 'Open file',
      css_classes: ['flat'],
    });
    openBtn.connect('clicked', () => {
      try {
        Gio.AppInfo.launch_default_for_uri(value, null);
      } catch {
        caption.label = 'Could not open file';
      }
    });
    const pathBtn = new Gtk.Button({
      icon_name: 'edit-copy-symbolic',
      tooltip_text: 'Copy file path',
      css_classes: ['flat'],
    });
    pathBtn.connect('clicked', () => {
      const path = local?.get_path() ?? value;
      send({copy: path});
      flashCopied('Path copied');
    });
    row.append(openBtn);
    row.append(pathBtn);
  } else if (showingHistory) {
    const isPinned = pinned.has(value);
    const pinBtn = new Gtk.ToggleButton({
      icon_name: 'view-pin-symbolic',
      tooltip_text: isPinned ? 'Unpin item' : 'Pin item',
      css_classes: ['flat'],
      active: isPinned,
    });
    pinBtn.connect('toggled', () => {
      if (pinBtn.active !== pinned.has(value)) send({pin: value});
    });
    row.append(pinBtn);
  }
  row.append(remove);
  const gesture = new Gtk.GestureClick();
  gesture.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
  let modifiers = 0;
  let presses = 1;
  gesture.connect('pressed', (controller, nPress) => {
    modifiers = controller.get_current_event_state();
    presses = nPress;
  });
  button.add_controller(gesture);
  button.connect('clicked', () => {
    if (file) {
      const shift = !!(modifiers & Gdk.ModifierType.SHIFT_MASK);
      const ctrl = !!(modifiers & Gdk.ModifierType.CONTROL_MASK);
      if (presses >= 2 && !multi.active && !ctrl && !shift) {
        presses = 1;
        modifiers = 0;
        try {
          Gio.AppInfo.launch_default_for_uri(value, null);
        } catch {
          caption.label = 'Could not open file';
        }
        return;
      }
      if (!multi.active && !ctrl && !shift) selected.clear();
      selected = selectFiles(files, selected, value, anchor, shift);
      if (!shift || !anchor) anchor = value;
      modifiers = 0;
      presses = 1;
      draw();
    } else {
      send({copy: value});
      flashCopied('Copied');
    }
  });
  const drag = new Gtk.DragSource({actions: Gdk.DragAction.COPY});
  // GTK 4.14 buttons can claim the pointer before a bubbling drag source
  // gets the initial motion, especially after the same row was clicked.
  drag.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
  drag.connect('prepare', () => {
    if (!file) return Gdk.ContentProvider.new_for_value(value);
    const group = selected.has(value) ? files.filter((uri) => selected.has(uri)) : [value];
    return Gdk.ContentProvider.new_for_value(
      Gdk.FileList.new_from_array(group.map((uri) => Gio.File.new_for_uri(uri))),
    );
  });
  button.add_controller(drag);
  list.append(row);
}

multi.connect('toggled', () => {
  if (!multi.active) {
    selected.clear();
    anchor = '';
  }
  draw();
});
switcher.connect('clicked', () => {
  resetSelection();
  showingHistory = !showingHistory;
  clearSearchTimer();
  if (!showingHistory) {
    searchQuery = '';
    search.text = '';
  }
  draw();
  if (showingHistory) search.grab_focus();
});
pauseBtn.connect('toggled', () => {
  if (pauseBtn.active !== paused) {
    paused = pauseBtn.active;
    send({pause: paused});
    draw();
  }
});
search.connect('changed', () => {
  clearSearchTimer();
  searchTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
    searchTimer = 0;
    searchQuery = search.text;
    draw();
    return GLib.SOURCE_REMOVE;
  });
});
undoClear.connect('clicked', () => {
  if (!clearedState) return;
  files = clearedState.files;
  texts = clearedState.texts;
  clearUndo();
  update();
});
clear.connect('clicked', () => {
  if (showingHistory) {
    send({clear: true});
    return;
  }
  if (!files.length && !texts.length) return;
  clearUndo();
  clearedState = {files: [...files], texts: [...texts]};
  undoClear.visible = true;
  undoTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 6000, () => {
    undoTimer = 0;
    clearedState = undefined;
    undoClear.visible = false;
    return GLib.SOURCE_REMOVE;
  });
  if (selected.size) files = files.filter((uri) => !selected.has(uri));
  else {
    files = [];
    texts = [];
  }
  resetSelection();
  update();
});
const submit = () => {
  if (showText(editor.text)) editor.text = '';
};
editor.connect('activate', submit);
save.connect('clicked', submit);
const drop = Gtk.DropTarget.new(Gdk.FileList.$gtype, Gdk.DragAction.COPY);
drop.set_gtypes([Gdk.FileList.$gtype, GObject.TYPE_STRING]);
drop.connect('drop', (_target, items) => {
  if (typeof items === 'string') return showText(items);
  if (!(items instanceof Gdk.FileList)) return false;
  const incoming = items
    .get_files()
    .filter((f) => f.is_native())
    .map((f) => f.get_uri());
  if (!incoming.length || files.length === 32) return false;
  files = mergeFiles(files, incoming);
  showingHistory = false;
  update();
  return true;
});
box.add_controller(drop);
const keys = new Gtk.EventControllerKey();
keys.connect('key-pressed', (_controller, key) => {
  if (key !== Gdk.KEY_Escape) return false;
  send({close: true});
  return true;
});
win.add_controller(keys);
win.connect('close-request', () => {
  closing = true;
  send({close: true});
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
    loop.quit();
    return GLib.SOURCE_REMOVE;
  });
  return false;
});

function shutdown() {
  closing = true;
  writeCancel.cancel();
  clearSearchTimer();
  clearUndo();
  if (copiedTimer) {
    GLib.Source.remove(copiedTimer);
    copiedTimer = 0;
  }
  win.destroy();
  loop.quit();
}

function read(control: Gio.DataInputStream) {
  control.read_line_async(GLib.PRIORITY_DEFAULT, null, (_, result) => {
    try {
      const [line] = control.read_line_finish_utf8(result);
      if (line === null) {
        shutdown();
        return;
      }
      const next = JSON.parse(line) as TrayUpdate;
      if (next.surface !== undefined || next.tone !== undefined) theme(next.surface, next.tone);
      let redraw = false;
      let forceHistory = false;
      if (next.enabled !== undefined) {
        if (enabled !== next.enabled) redraw = true;
        enabled = next.enabled;
        if (!enabled) showingHistory = false;
      }
      if (next.paused !== undefined) {
        const nextPaused = !!next.paused;
        if (paused !== nextPaused) redraw = true;
        paused = nextPaused;
      }
      if (next.history !== undefined) {
        history = next.history;
        if (showingHistory) redraw = true;
      }
      if (next.pinned !== undefined) {
        pinned = new Set(next.pinned);
        if (showingHistory) redraw = true;
      }
      if (next.showHistory && enabled) {
        showingHistory = true;
        redraw = true;
        forceHistory = true;
      }
      if (redraw) draw();
      if (forceHistory) search.grab_focus();
      read(control);
    } catch {
      shutdown();
    }
  });
}
read(input);
draw();
const x11Time = Number(GLib.getenv('MIRAI_X11_TIME'));
if (x11Time) win.present_with_time(x11Time);
else win.present();
if (showingHistory) search.grab_focus();
loop.run();
