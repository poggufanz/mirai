import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import {Lifetime} from './lifetime';
import {plainTextMime, remember, sortHistory, textLimit, validText} from './files';

// Observe only new CLIPBOARD selections after opt-in. PRIMARY and drag selections
// are deliberately ignored. Read at most one byte past the limit to detect truncation.
export class ClipboardHistory {
  items: string[] = [];
  pinned: string[] = [];
  paused = false;
  private watcher?: Lifetime;
  private read?: Gio.Cancellable;
  private limit = 20;
  constructor(private changed: () => void) {}

  get enabled() {
    return !!this.watcher;
  }

  get ordered() {
    return sortHistory(this.items, this.pinned);
  }

  private trim() {
    const pinSet = new Set(this.pinned);
    const unpinned = this.items.filter((item) => !pinSet.has(item));
    const room = Math.max(0, this.limit - this.pinned.length);
    this.items = [...this.pinned, ...unpinned.slice(0, room)];
  }

  configure(active: boolean, limit: number) {
    this.limit = limit;
    if (!active) {
      this.destroy();
      return;
    }
    this.pinned = this.pinned.slice(0, Math.min(limit, 32));
    this.trim();
    if (this.watcher) return;
    const owner = global.display.get_selection();
    const watch = (this.watcher = new Lifetime());
    watch.signal(
      owner,
      owner.connect('owner-changed', (_selection, type, source) => {
        if (type !== Meta.SelectionType.SELECTION_CLIPBOARD || this.paused) return;
        this.read?.cancel();
        if (!source) return;
        const mime = plainTextMime(owner.get_mimetypes(type) ?? []);
        if (!mime) return;
        const cancel = (this.read = new Gio.Cancellable());
        const output = Gio.MemoryOutputStream.new_resizable();
        owner.transfer_async(type, mime, textLimit + 1, output, cancel, (_source, result) => {
          try {
            const success = owner.transfer_finish(result);
            output.close(null);
            if (!success || cancel.is_cancelled() || watch.closed || this.paused || output.get_data_size() > textLimit)
              return;
            const bytes = output.steal_as_bytes().get_data();
            if (!bytes) return;
            const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes).replace(/\0$/, '');
            const items = remember(this.items, text, this.limit + this.pinned.length);
            if (items === this.items || this.items[0] === text) return;
            this.items = items;
            this.trim();
            this.changed();
          } catch {
            // A disappearing clipboard owner or a non-UTF8 selection is not history.
          } finally {
            if (this.read === cancel) this.read = undefined;
            if (!output.is_closed()) output.close(null);
          }
        });
      }),
    );
  }

  togglePin(text: string) {
    if (!validText(text)) return;
    if (this.pinned.includes(text)) {
      this.pinned = this.pinned.filter((item) => item !== text);
    } else {
      this.pinned = [text, ...this.pinned].slice(0, Math.min(this.limit, 32));
      if (!this.items.includes(text)) this.items = [text, ...this.items];
    }
    this.trim();
    this.changed();
  }

  setPaused(paused: boolean) {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) this.read?.cancel();
    this.changed();
  }

  clear(item?: string) {
    this.read?.cancel();
    if (item === undefined) {
      // Keep pinned items intact when clearing recent history.
      this.items = [...this.pinned];
    } else {
      this.pinned = this.pinned.filter((text) => text !== item);
      this.items = this.items.filter((text) => text !== item);
    }
    this.changed();
  }

  destroy() {
    this.watcher?.close();
    this.watcher = undefined;
    this.read?.cancel();
    this.read = undefined;
    this.items = [];
    this.pinned = [];
    this.paused = false;
  }
}
