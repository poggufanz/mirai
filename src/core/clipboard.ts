import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import {Lifetime} from './lifetime';
import {
  imageLimit,
  imageMime,
  imagePrefix,
  isImageToken,
  plainTextMime,
  remember,
  sortHistory,
  textLimit,
  validHistoryEntry,
  validText,
  type ClipboardImage,
} from './files';

function storageDir() {
  return GLib.build_filenamev([GLib.get_user_data_dir(), 'mirai', 'clipboard']);
}

function historyPath() {
  return GLib.build_filenamev([storageDir(), 'history.json']);
}

function mimeExt(mime: string) {
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/webp') return 'webp';
  return 'png';
}

function formatBytes(size: number) {
  return size >= 1024 * 1024
    ? (size / (1024 * 1024)).toFixed(1) + ' MB'
    : Math.max(1, Math.round(size / 1024)) + ' KB';
}

// Observe only new CLIPBOARD selections after opt-in. PRIMARY and drag selections
// are deliberately ignored. Persist text and bounded images locally until opted out.
export class ClipboardHistory {
  items: string[] = [];
  pinned: string[] = [];
  paused = false;
  private images = new Map<string, ClipboardImage>();
  private watcher?: Lifetime;
  private io = new Lifetime();
  private read?: Gio.Cancellable;
  private limit = 20;
  private loaded = false;
  private dirty = false;

  constructor(private changed: () => void) {}

  get enabled() {
    return !!this.watcher;
  }

  get ordered() {
    return sortHistory(this.items, this.pinned);
  }

  get imageRecord(): Record<string, ClipboardImage> {
    const out: Record<string, ClipboardImage> = {};
    for (const [key, meta] of this.images) out[key] = meta;
    return out;
  }

  imageMeta(token: string) {
    return this.images.get(token);
  }

  private trim() {
    const pinSet = new Set(this.pinned);
    const unpinned = this.items.filter((item) => !pinSet.has(item));
    const room = Math.max(0, this.limit - this.pinned.length);
    this.items = [...this.pinned, ...unpinned.slice(0, room)];
    const keep = new Set(this.items);
    for (const [token, meta] of this.images) {
      if (!keep.has(token)) {
        this.images.delete(token);
        try {
          Gio.File.new_for_path(meta.path).delete(null);
        } catch {
          /* Ignore already-missing files. */
        }
      }
    }
  }

  private load() {
    if (this.loaded) return;
    this.loaded = true;
    const path = historyPath();
    if (!GLib.file_test(path, GLib.FileTest.EXISTS)) return;
    try {
      const [ok, raw] = GLib.file_get_contents(path);
      if (!ok) return;
      const data = JSON.parse(new TextDecoder().decode(raw)) as {
        items?: unknown;
        pinned?: unknown;
        images?: Record<string, ClipboardImage>;
      };
      const base = storageDir() + '/';
      this.images.clear();
      if (data.images && typeof data.images === 'object') {
        for (const [token, meta] of Object.entries(data.images)) {
          if (
            isImageToken(token) &&
            meta &&
            typeof meta.path === 'string' &&
            meta.path.startsWith(base) &&
            typeof meta.mime === 'string' &&
            /^image\/(?:png|jpeg|webp)$/.test(meta.mime) &&
            GLib.file_test(meta.path, GLib.FileTest.IS_REGULAR)
          ) {
            this.images.set(token, meta);
          }
        }
      }
      const validStored = (entry: unknown): entry is string =>
        typeof entry === 'string' && (isImageToken(entry) ? this.images.has(entry) : validText(entry));
      this.items = Array.isArray(data.items) ? [...new Set(data.items.filter(validStored))] : [];
      this.pinned = Array.isArray(data.pinned)
        ? [...new Set(data.pinned.filter((p): p is string => validStored(p) && this.items.includes(p)))]
        : [];
      this.trim();
    } catch {
      this.items = [];
      this.pinned = [];
      this.images.clear();
    }
  }

  private saveNow() {
    this.io.cancel('save');
    this.dirty = false;
    try {
      const dir = storageDir();
      GLib.mkdir_with_parents(dir, 0o700);
      const payload = JSON.stringify({
        items: this.items,
        pinned: this.pinned,
        images: this.imageRecord,
      });
      GLib.file_set_contents(historyPath(), new TextEncoder().encode(payload));
    } catch {
      /* Persistence is best-effort on read-only homes. */
    }
  }

  private scheduleSave() {
    this.dirty = true;
    this.io.after('save', 250, () => this.saveNow());
  }

  private wipeDisk() {
    this.io.cancel('save');
    this.dirty = false;
    try {
      const dir = Gio.File.new_for_path(storageDir());
      if (!dir.query_exists(null)) return;
      const entries = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
      let info: Gio.FileInfo | null;
      while ((info = entries.next_file(null))) {
        try {
          dir.get_child(info.get_name()).delete(null);
        } catch {
          /* Ignore individual cleanup failures. */
        }
      }
      entries.close(null);
    } catch {
      /* Ignore missing directory or permissions. */
    }
  }

  configure(active: boolean, limit: number) {
    this.limit = limit;
    if (!active) {
      this.wipeDisk();
      this.loaded = false;
      this.watcher?.close();
      this.watcher = undefined;
      this.read?.cancel();
      this.read = undefined;
      this.items = [];
      this.pinned = [];
      this.images.clear();
      this.paused = false;
      return;
    }
    this.load();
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
        const mimes = owner.get_mimetypes(type) ?? [];
        const textMime = plainTextMime(mimes);
        const imgMime = !textMime ? imageMime(mimes) : undefined;
        const mime = textMime ?? imgMime;
        if (!mime) return;
        const maxSize = textMime ? textLimit : imageLimit;
        const cancel = (this.read = new Gio.Cancellable());
        const output = Gio.MemoryOutputStream.new_resizable();
        owner.transfer_async(type, mime, maxSize + 1, output, cancel, (_source, result) => {
          try {
            const success = owner.transfer_finish(result);
            output.close(null);
            if (!success || cancel.is_cancelled() || watch.closed || this.paused || output.get_data_size() > maxSize)
              return;
            const bytes = output.steal_as_bytes().get_data();
            if (!bytes || !bytes.length) return;
            if (textMime) {
              const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes).replace(/\0$/, '');
              const items = remember(this.items, text, this.limit + this.pinned.length);
              if (items === this.items || this.items[0] === text) return;
              this.items = items;
            } else if (imgMime) {
              const checksum = GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, bytes);
              if (!checksum) return;
              const ext = mimeExt(imgMime);
              const hash = checksum.slice(0, 16);
              const token = imagePrefix + hash + '.' + ext;
              const dir = storageDir();
              GLib.mkdir_with_parents(dir, 0o700);
              const path = GLib.build_filenamev([dir, 'img-' + hash + '.' + ext]);
              GLib.file_set_contents(path, bytes);
              const label = 'Image · ' + ext.toUpperCase() + ' · ' + formatBytes(bytes.length);
              this.images.set(token, {token, path, mime: imgMime, bytes: bytes.length, label, created: Date.now()});
              const items = remember(this.items, token, this.limit + this.pinned.length);
              if (items === this.items || this.items[0] === token) return;
              this.items = items;
            }
            this.trim();
            this.scheduleSave();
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

  togglePin(entry: string) {
    if (!validHistoryEntry(entry)) return;
    if (isImageToken(entry) && !this.images.has(entry)) return;
    if (this.pinned.includes(entry)) {
      this.pinned = this.pinned.filter((item) => item !== entry);
    } else {
      this.pinned = [entry, ...this.pinned].slice(0, Math.min(this.limit, 32));
      if (!this.items.includes(entry)) this.items = [entry, ...this.items];
    }
    this.trim();
    this.scheduleSave();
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
      this.pinned = this.pinned.filter((entry) => entry !== item);
      this.items = this.items.filter((entry) => entry !== item);
    }
    this.trim();
    this.saveNow();
    this.changed();
  }

  destroy() {
    if (this.dirty && this.watcher) this.saveNow();
    this.io.close();
    this.watcher?.close();
    this.watcher = undefined;
    this.read?.cancel();
    this.read = undefined;
    this.items = [];
    this.pinned = [];
    this.images.clear();
    this.paused = false;
  }
}
