import Cairo from 'gi://cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {SelectArea} from 'resource:///org/gnome/shell/ui/screenshot.js';
import {action, icon, iconButton, label, row, space, stack} from './widgets';
import {readFileBytes} from '../core/storage';

type Point = {x: number; y: number};
type Tool = 'text' | 'pen' | 'arrow';
type Annotation =
  | {kind: 'pen'; points: Point[]}
  | {kind: 'arrow'; start: Point; end: Point}
  | {kind: 'text'; point: Point; text: string};

type CairoContext = {
  save(): void;
  restore(): void;
  scale(x: number, y: number): void;
  setSourceSurface(surface: CairoSurface, x: number, y: number): void;
  setSourceRGBA(r: number, g: number, b: number, a: number): void;
  setLineCap(value: number): void;
  setLineJoin(value: number): void;
  setLineWidth(value: number): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  stroke(): void;
  fill(): void;
  paint(): void;
  selectFontFace(name: string, slant: number, weight: number): void;
  setFontSize(value: number): void;
  showText(text: string): void;
  $dispose(): void;
};

type CairoSurface = {
  getWidth(): number;
  getHeight(): number;
  writeToPNG(path: string): void;
};

type CairoApi = {
  ImageSurface: {
    createFromPNG(path: string): CairoSurface;
    new (format: number, width: number, height: number): CairoSurface;
  };
  Context: new (surface: CairoSurface) => CairoContext;
};

const cairoApi = Cairo as unknown as CairoApi;

type ScreenshotUI = {
  open?: (mode?: number) => Promise<void> | void;
  visible?: boolean;
  screencast_in_progress?: boolean;
};

function screenshotUI() {
  return (Main as typeof Main & {screenshotUI?: ScreenshotUI}).screenshotUI;
}

// UIMode.SCREENCAST in GNOME Shell's native screenshot UI. The public open()
// method accepts this mode on the supported GNOME 46–51 releases.
const nativeScreencastMode = 1;

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function picturesDirectory() {
  const special = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES);
  return special || GLib.build_filenamev([GLib.get_home_dir(), 'Pictures']);
}

function timestamp() {
  const date = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

async function writeBytes(path: string, bytes: GLib.Bytes) {
  const file = Gio.File.new_for_path(path);
  const parent = file.get_parent()?.get_path();
  if (parent) GLib.mkdir_with_parents(parent, 0o700);
  await new Promise<void>((resolve, reject) => {
    file.replace_contents_bytes_async(
      bytes,
      null,
      false,
      Gio.FileCreateFlags.REPLACE_DESTINATION | Gio.FileCreateFlags.PRIVATE,
      null,
      (_file, result) => {
        try {
          file.replace_contents_finish(result);
          try {
            if (path) GLib.chmod(path, 0o600);
          } catch {
            /* Best effort on filesystems without chmod. */
          }
          resolve();
        } catch (error) {
          reject(error);
        }
      },
    );
  });
}

export class Capture {
  readonly actor = stack('mirai-capture');
  private mode: 'home' | 'editor' = 'home';
  private renderedMode?: 'home' | 'editor';
  private selector?: SelectArea;
  private busy = false;
  private filePath = '';
  private surface?: CairoSurface;
  private annotations: Annotation[] = [];
  private tool: Tool = 'arrow';
  private toolButtons = new Map<Tool, St.Button>();
  private canvas?: St.DrawingArea;
  private canvasFrame?: St.Widget;
  private entryLayer?: St.Widget;
  private editingEntry?: St.Entry;
  private drawing = false;
  private activePoints: Point[] = [];
  private activeStart?: Point;
  private activeEnd?: Point;
  private status = '';

  constructor(
    private closeDrawer: () => void,
    private openEditor: () => void,
    private focusEntry: (entry?: St.Entry) => void,
    private resize: () => void,
  ) {}

  draw() {
    if (this.renderedMode === this.mode) {
      this.canvas?.queue_repaint();
      return;
    }
    this.renderedMode = this.mode;
    this.actor.destroy_all_children();
    this.toolButtons.clear();
    this.canvas = undefined;
    this.canvasFrame = undefined;
    this.entryLayer = undefined;
    if (this.mode === 'editor') this.renderEditor();
    else this.renderHome();
  }

  showHome() {
    this.commitText();
    this.mode = 'home';
    this.renderedMode = undefined;
    this.draw();
    this.resize();
  }

  screenshot(selectArea: boolean) {
    if (this.busy) return;
    this.busy = true;
    this.status = 'Preparing native screenshot…';
    this.closeDrawer();
    void this.capture(selectArea).finally(() => {
      this.busy = false;
    });
  }

  record() {
    if (this.busy) return;
    this.closeDrawer();
    const ui = screenshotUI();
    if (!ui?.open) {
      Main.notify('Screen recording unavailable', 'GNOME Shell does not expose its native recorder here.');
      return;
    }
    try {
      void Promise.resolve(ui.open(nativeScreencastMode)).catch(() => {
        Main.notify('Screen recording unavailable', 'The native GNOME recorder could not be opened.');
      });
    } catch {
      Main.notify('Screen recording unavailable', 'The native GNOME recorder could not be opened.');
    }
  }

  private renderHome() {
    this.actor.add_child(
      row(
        icon('camera-photo-symbolic', 17),
        label('Capture', 'mirai-title'),
        space(),
        label('Native Wayland tools', 'mirai-caption'),
      ),
    );
    const card = stack('mirai-card mirai-detail');
    card.add_child(
      label(
        'Take a screenshot with GNOME Shell, record your screen with the native recorder, or annotate a capture before saving it.',
        'mirai-muted',
        true,
      ),
    );
    card.add_child(
      row(
        action('Select area', () => this.screenshot(true), 'mirai-primary'),
        action('Full screen', () => this.screenshot(false), 'mirai-chip'),
        action('Screen record', () => this.record(), 'mirai-chip'),
      ),
    );
    this.actor.add_child(card);
    if (this.status) this.actor.add_child(label(this.status, 'mirai-caption', true));
  }

  private renderEditor() {
    const back = iconButton('Back to capture tools', 'go-previous-symbolic', () => this.showHome());
    const save = action('Save PNG', () => void this.save(), 'mirai-primary');
    this.actor.add_child(row(back, icon('camera-photo-symbolic', 15), label('Annotate screenshot', 'mirai-title'), space(), save));

    this.canvasFrame = new St.Widget({
      style_class: 'mirai-capture-canvas-frame',
      layout_manager: new Clutter.BinLayout(),
      x_expand: true,
      y_expand: true,
      reactive: true,
      clip_to_allocation: true,
    });
    this.canvas = new St.DrawingArea({
      style_class: 'mirai-capture-canvas',
      x_expand: true,
      y_expand: true,
      reactive: false,
    });
    this.entryLayer = new St.Widget({x_expand: true, y_expand: true, reactive: false});
    this.canvasFrame.add_child(this.canvas);
    this.canvasFrame.add_child(this.entryLayer);
    this.canvas.connect('repaint', (area) => this.repaint(area));
    this.canvasFrame.connect('button-press-event', (_actor, event) => this.pointerPress(event));
    this.canvasFrame.connect('motion-event', (_actor, event) => this.pointerMotion(event));
    this.canvasFrame.connect('button-release-event', (_actor, event) => this.pointerRelease(event));
    this.actor.add_child(this.canvasFrame);

    const tools = row();
    this.addTool(tools, 'text', 'Text', 'insert-text-symbolic');
    this.addTool(tools, 'pen', 'Pen', 'document-edit-symbolic');
    this.addTool(tools, 'arrow', 'Arrow', 'go-next-symbolic');
    tools.add_child(iconButton('Undo annotation', 'edit-undo-symbolic', () => this.undo(), 'mirai-chip'));
    tools.add_child(iconButton('Copy annotated screenshot', 'edit-copy-symbolic', () => void this.copy(), 'mirai-chip'));
    this.actor.add_child(tools);
    this.actor.add_child(
      label(
        this.status || 'Choose Text, Pen or Arrow, then interact directly with the image.',
        'mirai-caption',
        true,
      ),
    );
    this.refreshToolStyles();
  }

  private addTool(parent: St.BoxLayout, tool: Tool, name: string, glyph: string) {
    const button = iconButton(name, glyph, () => this.selectTool(tool), 'mirai-chip');
    parent.add_child(button);
    this.toolButtons.set(tool, button);
  }

  private selectTool(tool: Tool) {
    this.commitText();
    this.tool = tool;
    this.refreshToolStyles();
  }

  private refreshToolStyles() {
    for (const [tool, button] of this.toolButtons) {
      button.checked = this.tool === tool;
      button.style_class = this.tool === tool ? 'mirai-chip mirai-primary' : 'mirai-chip';
    }
  }

  private point(event: Clutter.Event): Point {
    const [x, y] = event.get_coords();
    const [left, top] = this.canvasFrame?.get_transformed_position() ?? [0, 0];
    const [width, height] = this.canvasFrame?.get_transformed_size() ?? [1, 1];
    return {
      x: clamp((x - left) / Math.max(1, width), 0, 1),
      y: clamp((y - top) / Math.max(1, height), 0, 1),
    };
  }

  private pointerPress(event: Clutter.Event) {
    if (event.get_button() !== 1 || !this.canvasFrame) return Clutter.EVENT_PROPAGATE;
    const point = this.point(event);
    if (this.tool === 'text') {
      this.addText(point);
      return Clutter.EVENT_STOP;
    }
    this.drawing = true;
    if (this.tool === 'pen') this.activePoints = [point];
    else {
      this.activeStart = point;
      this.activeEnd = point;
    }
    this.canvas?.queue_repaint();
    return Clutter.EVENT_STOP;
  }

  private pointerMotion(event: Clutter.Event) {
    if (!this.drawing) return Clutter.EVENT_PROPAGATE;
    const point = this.point(event);
    if (this.tool === 'pen') this.activePoints.push(point);
    else this.activeEnd = point;
    this.canvas?.queue_repaint();
    return Clutter.EVENT_STOP;
  }

  private pointerRelease(event: Clutter.Event) {
    if (!this.drawing || event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
    const point = this.point(event);
    this.drawing = false;
    if (this.tool === 'pen') {
      this.activePoints.push(point);
      if (this.activePoints.length > 1) this.annotations.push({kind: 'pen', points: [...this.activePoints]});
      this.activePoints = [];
    } else if (this.activeStart) {
      this.activeEnd = point;
      if (Math.hypot(point.x - this.activeStart.x, point.y - this.activeStart.y) > 0.01)
        this.annotations.push({kind: 'arrow', start: this.activeStart, end: point});
      this.activeStart = undefined;
      this.activeEnd = undefined;
    }
    this.canvas?.queue_repaint();
    return Clutter.EVENT_STOP;
  }

  private addText(point: Point) {
    if (!this.entryLayer || this.editingEntry) return;
    const input = new St.Entry({
      hint_text: 'Type text',
      accessible_name: 'Screenshot annotation text',
      style_class: 'mirai-capture-entry',
      can_focus: true,
      width: 190,
    });
    input.text = '';
    this.entryLayer.add_child(input);
    const [width, height] = this.canvasFrame?.get_size() ?? [1, 1];
    input.set_position(point.x * Math.max(0, width - 190), point.y * Math.max(0, height - 34));
    this.editingEntry = input;
    const commit = () => this.commitText(input, point);
    input.clutter_text.connect('activate', commit);
    input.clutter_text.connect('key-focus-out', commit);
    this.focusEntry(input);
    this.resize();
  }

  private commitText(input = this.editingEntry, point?: Point) {
    if (!input) return;
    const text = input.text.trim().slice(0, 160);
    if (!point) {
      const [x, y] = input.get_position();
      const [width, height] = this.canvasFrame?.get_size() ?? [1, 1];
      point = {x: clamp(x / Math.max(1, width), 0, 1), y: clamp(y / Math.max(1, height), 0, 1)};
    }
    if (input.get_parent()) input.get_parent()!.remove_child(input);
    input.destroy();
    if (this.editingEntry === input) this.editingEntry = undefined;
    this.focusEntry();
    if (text) this.annotations.push({kind: 'text', point, text});
    this.canvas?.queue_repaint();
    this.resize();
  }

  private undo() {
    this.commitText();
    this.annotations.pop();
    this.canvas?.queue_repaint();
  }

  private paintArrow(cr: CairoContext, start: Point, end: Point, width: number, height: number) {
    const sx = start.x * width;
    const sy = start.y * height;
    const ex = end.x * width;
    const ey = end.y * height;
    const angle = Math.atan2(ey - sy, ex - sx);
    const head = Math.max(14, Math.min(width, height) * 0.035);
    cr.moveTo(sx, sy);
    cr.lineTo(ex, ey);
    cr.stroke();
    cr.moveTo(ex, ey);
    cr.lineTo(ex - head * Math.cos(angle - Math.PI / 6), ey - head * Math.sin(angle - Math.PI / 6));
    cr.lineTo(ex - head * Math.cos(angle + Math.PI / 6), ey - head * Math.sin(angle + Math.PI / 6));
    cr.closePath();
    cr.fill();
  }

  private paintAnnotations(cr: CairoContext, width: number, height: number) {
    cr.setLineCap(1);
    cr.setLineJoin(1);
    cr.setLineWidth(Math.max(4, Math.min(width, height) * 0.008));
    cr.setSourceRGBA(1, 0.25, 0.24, 0.96);
    for (const annotation of [...this.annotations, ...(this.drawing && this.tool === 'pen' && this.activePoints.length > 1 ? [{kind: 'pen', points: this.activePoints} as Annotation] : [])]) {
      if (annotation.kind === 'pen') {
        cr.moveTo(annotation.points[0].x * width, annotation.points[0].y * height);
        for (const point of annotation.points.slice(1)) cr.lineTo(point.x * width, point.y * height);
        cr.stroke();
      } else if (annotation.kind === 'arrow') {
        this.paintArrow(cr, annotation.start, annotation.end, width, height);
      } else {
        const x = annotation.point.x * width;
        const y = annotation.point.y * height;
        const size = Math.max(24, Math.min(width, height) * 0.045);
        cr.selectFontFace('Sans', 0, 1);
        cr.setFontSize(size);
        cr.setSourceRGBA(0, 0, 0, 0.72);
        cr.moveTo(x + 2, y + size + 2);
        cr.showText(annotation.text);
        cr.setSourceRGBA(1, 1, 1, 1);
        cr.moveTo(x, y + size);
        cr.showText(annotation.text);
      }
    }
    if (this.drawing && this.tool === 'arrow' && this.activeStart && this.activeEnd) {
      cr.setSourceRGBA(1, 0.25, 0.24, 0.8);
      this.paintArrow(cr, this.activeStart, this.activeEnd, width, height);
    }
  }

  private repaint(area: St.DrawingArea) {
    const cr = area.get_context() as unknown as CairoContext;
    const [width, height] = area.get_surface_size();
    cr.setSourceRGBA(0.04, 0.05, 0.08, 1);
    cr.paint();
    if (this.surface) {
      const sourceWidth = this.surface.getWidth();
      const sourceHeight = this.surface.getHeight();
      cr.save();
      cr.scale(width / sourceWidth, height / sourceHeight);
      cr.setSourceSurface(this.surface, 0, 0);
      cr.paint();
      this.paintAnnotations(cr, sourceWidth, sourceHeight);
      cr.restore();
    }
    cr.$dispose();
  }

  private async capture(selectArea: boolean) {
    try {
      let bytes: GLib.Bytes;
      if (selectArea) {
        this.selector = new SelectArea();
        const area = await this.selector.selectAsync();
        this.selector = undefined;
        if (!area || area.width < 5 || area.height < 5) {
          this.status = 'Screenshot cancelled.';
          this.mode = 'home';
          this.renderedMode = undefined;
          this.openEditor();
          this.draw();
          this.resize();
          return;
        }
        const stream = Gio.MemoryOutputStream.new_resizable();
        try {
          await new Shell.Screenshot().screenshot_area(area.x, area.y, area.width, area.height, stream);
        } finally {
          stream.close(null);
        }
        bytes = stream.steal_as_bytes();
      } else {
        const stream = Gio.MemoryOutputStream.new_resizable();
        try {
          await new Shell.Screenshot().screenshot(false, stream);
        } finally {
          stream.close(null);
        }
        bytes = stream.steal_as_bytes();
      }
      const dir = GLib.build_filenamev([picturesDirectory(), 'Mirai']);
      GLib.mkdir_with_parents(dir, 0o700);
      const path = GLib.build_filenamev([dir, 'Mirai Screenshot ' + timestamp() + '.png']);
      await writeBytes(path, bytes);
      this.filePath = path;
      this.surface = cairoApi.ImageSurface.createFromPNG(path);
      this.annotations = [];
      this.status = 'Captured · add text, pen strokes or arrows, then save.';
      this.mode = 'editor';
      this.renderedMode = undefined;
      this.openEditor();
      this.draw();
      this.resize();
    } catch {
      this.selector = undefined;
      this.status = 'Screenshot failed. Try the native capture again.';
      this.mode = 'home';
      this.renderedMode = undefined;
      this.openEditor();
      this.draw();
      this.resize();
    }
  }

  private async save() {
    this.commitText();
    if (!this.filePath || !this.surface) return;
    try {
      const width = this.surface.getWidth();
      const height = this.surface.getHeight();
      const output = new cairoApi.ImageSurface(0, width, height);
      const cr = new cairoApi.Context(output);
      cr.setSourceSurface(this.surface, 0, 0);
      cr.paint();
      this.paintAnnotations(cr, width, height);
      cr.$dispose();
      const temp = this.filePath + '.tmp.png';
      output.writeToPNG(temp);
      const tempFile = Gio.File.new_for_path(temp);
      tempFile.move(Gio.File.new_for_path(this.filePath), Gio.FileCopyFlags.OVERWRITE, null, null);
      this.surface = cairoApi.ImageSurface.createFromPNG(this.filePath);
      this.status = 'Saved · ' + this.filePath;
      this.canvas?.queue_repaint();
    } catch {
      this.status = 'Could not save the annotated PNG.';
    }
    this.renderedMode = undefined;
    this.draw();
    this.resize();
  }

  private async copy() {
    if (!this.filePath) return;
    await this.save();
    const bytes = await readFileBytes(this.filePath);
    if (!bytes) return;
    St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, 'image/png', new GLib.Bytes(bytes));
    this.status = 'Copied annotated screenshot to the clipboard.';
    this.renderedMode = undefined;
    this.draw();
    this.resize();
  }

  cancel() {
    this.selector?._grabHelper.ungrab();
    this.selector = undefined;
    this.commitText();
  }

  escape() {
    if (this.editingEntry) {
      this.commitText();
      return true;
    }
    if (this.mode === 'editor') {
      this.showHome();
      return true;
    }
    return false;
  }

  destroy() {
    this.cancel();
    this.actor.get_parent()?.remove_child(this.actor);
    this.actor.destroy();
  }
}
