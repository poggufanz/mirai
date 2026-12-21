import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import {SelectArea} from 'resource:///org/gnome/shell/ui/screenshot.js';
import {transform} from './process';

export class Ocr {
  private selector?: SelectArea;
  private running?: Gio.Cancellable;

  constructor(
    private path: string,
    private status: (text: string, result?: string, failed?: boolean) => void,
  ) {}

  async recognizeBytes(bytes: Uint8Array, language: string) {
    if (this.selector || this.running) return;
    if (!/^[a-zA-Z0-9_]+(?:\+[a-zA-Z0-9_]+){0,5}$/.test(language)) {
      this.status('Check OCR languages in Preferences', undefined, true);
      return;
    }
    const cancel = (this.running = new Gio.Cancellable());
    try {
      this.status('Reading text…');
      const text = (
        await transform(['python3', this.path + '/ocr.py', language], new GLib.Bytes(bytes), cancel, 20000)
      ).trim();
      if (!cancel.is_cancelled()) this.status(text ? 'Copied to clipboard' : 'No text detected', text);
    } catch {
      if (!cancel.is_cancelled())
        this.status('OCR failed — check Tesseract and language data (' + language + ')', undefined, true);
    } finally {
      this.running = undefined;
    }
  }

  async start(language: string) {
    if (this.selector || this.running) return;
    if (!/^[a-zA-Z0-9_]+(?:\+[a-zA-Z0-9_]+){0,5}$/.test(language)) {
      this.status('Check OCR languages in Preferences', undefined, true);
      return;
    }
    const cancel = (this.running = new Gio.Cancellable());
    try {
      this.selector = new SelectArea();
      const area = await this.selector.selectAsync();
      this.selector = undefined;
      if (!area || cancel.is_cancelled() || area.width < 5 || area.height < 5) return;
      const stream = Gio.MemoryOutputStream.new_resizable();
      try {
        await new Shell.Screenshot().screenshot_area(area.x, area.y, area.width, area.height, stream);
      } finally {
        stream.close(null);
      }
      if (cancel.is_cancelled()) return;
      this.status('Reading text…');
      const text = (
        await transform(['python3', this.path + '/ocr.py', language], stream.steal_as_bytes(), cancel, 20000)
      ).trim();
      if (!cancel.is_cancelled()) this.status(text ? 'Copied to clipboard' : 'No text detected', text);
    } catch {
      if (!cancel.is_cancelled() && !this.selector)
        this.status('OCR failed — check Tesseract and language data (' + language + ')', undefined, true);
    } finally {
      this.selector = undefined;
      this.running = undefined;
    }
  }

  cancel() {
    this.running?.cancel();
    this.selector?._grabHelper.ungrab();
  }
}
