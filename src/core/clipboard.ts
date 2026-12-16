import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import {Lifetime} from './lifetime';
import {plainTextMime, remember, textLimit} from './files';

// Observe only new CLIPBOARD selections after opt-in. PRIMARY and drag selections
// are deliberately ignored. Read at most one byte past the limit to detect truncation.
export class ClipboardHistory {
  items: string[] = [];
  private watcher?: Lifetime;
  private read?: Gio.Cancellable;
  private limit = 20;
  constructor(private changed: () => void) {}

  get enabled() {
    return !!this.watcher;
  }

  configure(active: boolean, limit: number) {
    this.limit = limit;
    if (!active) {
      this.destroy();
      return;
    }
    this.items = this.items.slice(0, limit);
    if (this.watcher) return;
    const owner = global.display.get_selection();
    const watch = (this.watcher = new Lifetime());
    watch.signal(
      owner,
      owner.connect('owner-changed', (_selection, type, source) => {
        if (type !== Meta.SelectionType.SELECTION_CLIPBOARD) return;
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
            if (!success || cancel.is_cancelled() || watch.closed || output.get_data_size() > textLimit)
              return;
            const bytes = output.steal_as_bytes().get_data();
            if (!bytes) return;
            const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes).replace(/\0$/, '');
            const items = remember(this.items, text, this.limit);
            if (items === this.items || this.items[0] === text) return;
            this.items = items;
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

  clear(item?: string) {
    this.read?.cancel();
    this.items = item === undefined ? [] : this.items.filter((text) => text !== item);
    this.changed();
  }

  destroy() {
    this.watcher?.close();
    this.watcher = undefined;
    this.read?.cancel();
    this.read = undefined;
    this.items = [];
  }
}
