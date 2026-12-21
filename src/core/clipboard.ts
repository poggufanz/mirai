import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import {Lifetime} from './lifetime';
import {
  imageLimit,
  imageMime,
  imagePrefix,
  isClipboardAppIgnored,
  isImageToken,
  plainTextMime,
  remember,
  sortHistory,
  textLimit,
  validHistoryEntry,
  validText,
  type ClipboardImage,
} from './files';
import {deleteFile, readFileText, uriExists, wipeDir, writeFileBytes, writeFileText} from './storage';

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
// are deliberately ignored. Persist text and bounded images asynchronously on disk.
export class ClipboardHistory {
  items: string[] = [];
  pinned: string[] = [];
  paused = false;
  version = 0;
  lastDelta?: {added?: string; removed?: string};
  private images = new Map<string, ClipboardImage>();
  private watcher?: Lifetime;
  private io = new Lifetime();
  private read?: Gio.Cancellable;
  private limit = 20;
  private loaded = false;
  private dirty = false;
  private gen = 0;
  private undoSnapshot?: {items: string[]; pinned: string[]; images: [string, ClipboardImage][]};

  constructor(
    private changed: () => void,
    private ignoredApps: () => string = () => '',
  ) {}

  private notify(delta?: {added?: string; removed?: string}) {
    this.version++;
    this.lastDelta = delta;
    this.changed();
  }

  get enabled() {
    return !!this.watcher;
  }

  get canUndo() {
    return !!this.undoSnapshot;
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

  private expireUndo() {
    this.io.cancel('undo');
    const old = this.undoSnapshot;
    this.undoSnapshot = undefined;
    if (!old) return;
    const keep = new Set(this.items);
    for (const [token, meta] of old.images) {
      if (!keep.has(token)) void deleteFile(meta.path);
    }
  }

  private trim(deferImageDelete = false) {
    const pinSet = new Set(this.pinned);
    const unpinned = this.items.filter((item) => !pinSet.has(item));
    const room = Math.max(0, this.limit - this.pinned.length);
    this.items = [...this.pinned, ...unpinned.slice(0, room)];
    if (deferImageDelete) return;
    const keep = new Set(this.items);
    for (const [token, meta] of this.images) {
      if (!keep.has(token)) {
        this.images.delete(token);
        void deleteFile(meta.path);
      }
    }
  }

  private load() {
    if (this.loaded) return;
    this.loaded = true;
    const token = ++this.gen;
    void readFileText(historyPath()).then(async (text) => {
      if (!text || token !== this.gen || !this.watcher) return;
      try {
        const data = JSON.parse(text) as {
          items?: unknown;
          pinned?: unknown;
          images?: Record<string, ClipboardImage>;
        };
        const base = storageDir() + '/';
        const restoredImages = new Map<string, ClipboardImage>();
        if (data.images && typeof data.images === 'object') {
          const checks = await Promise.all(
            Object.entries(data.images).map(async ([imgKey, meta]) => {
              if (
                !isImageToken(imgKey) ||
                !meta ||
                typeof meta.path !== 'string' ||
                !meta.path.startsWith(base) ||
                typeof meta.mime !== 'string' ||
                !/^image\/(?:png|jpeg|webp)$/.test(meta.mime)
              )
                return null;
              const ok = await uriExists(Gio.File.new_for_path(meta.path).get_uri());
              return ok ? ([imgKey, meta] as const) : null;
            }),
          );
          if (token !== this.gen || !this.watcher) return;
          for (const entry of checks) if (entry) restoredImages.set(entry[0], entry[1]);
        }
        const validStored = (entry: unknown): entry is string =>
          typeof entry === 'string' && (isImageToken(entry) ? restoredImages.has(entry) : validText(entry));
        const storedItems = Array.isArray(data.items) ? [...new Set(data.items.filter(validStored))] : [];
        const storedPinned = Array.isArray(data.pinned)
          ? [...new Set(data.pinned.filter((p): p is string => validStored(p) && storedItems.includes(p)))]
          : [];
        if (!storedItems.length && !storedPinned.length) return;
        for (const [k, v] of restoredImages) if (!this.images.has(k)) this.images.set(k, v);
        this.items = [...new Set([...this.items, ...storedItems])];
        this.pinned = [...new Set([...this.pinned, ...storedPinned])].slice(0, Math.min(this.limit, 32));
        this.trim();
        this.notify();
      } catch {
        /* Corrupt history file is ignored. */
      }
    });
  }

  private saveNow() {
    this.io.cancel('save');
    this.dirty = false;
    const payload = JSON.stringify({
      items: this.items,
      pinned: this.pinned,
      images: this.imageRecord,
    });
    void writeFileText(historyPath(), payload);
  }

  private scheduleSave() {
    this.dirty = true;
    this.io.after('save', 250, () => this.saveNow());
  }

  private wipeDisk() {
    this.gen++;
    this.io.cancel('save');
    this.expireUndo();
    this.dirty = false;
    void wipeDir(storageDir());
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
        const focusWin = global.display.focus_window;
        if (
          focusWin &&
          isClipboardAppIgnored(
            focusWin.get_wm_class?.() ?? '',
            focusWin.get_title?.() ?? '',
            this.ignoredApps(),
          )
        )
          return;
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
            this.gen++;
            let addedItem: string | undefined;
            if (textMime) {
              const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes).replace(/\0$/, '');
              const items = remember(this.items, text, this.limit + this.pinned.length);
              if (items === this.items || this.items[0] === text) return;
              this.items = items;
              addedItem = text;
            } else if (imgMime) {
              const checksum = GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, bytes);
              if (!checksum) return;
              const ext = mimeExt(imgMime);
              const hash = checksum.slice(0, 16);
              const token = imagePrefix + hash + '.' + ext;
              const path = GLib.build_filenamev([storageDir(), 'img-' + hash + '.' + ext]);
              const label = 'Image · ' + ext.toUpperCase() + ' · ' + formatBytes(bytes.length);
              this.images.set(token, {token, path, mime: imgMime, bytes: bytes.length, label, created: Date.now()});
              const items = remember(this.items, token, this.limit + this.pinned.length);
              if (items === this.items || this.items[0] === token) return;
              this.items = items;
              addedItem = token;
              void writeFileBytes(path, bytes).then(() => {
                if (!watch.closed) this.notify();
              });
            }
            const beforeLen = this.items.length;
            this.trim();
            this.scheduleSave();
            this.notify(
              addedItem && !imgMime && this.items.length === beforeLen && this.pinned.length === 0
                ? {added: addedItem}
                : undefined,
            );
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
    this.gen++;
    if (this.pinned.includes(entry)) {
      this.pinned = this.pinned.filter((item) => item !== entry);
    } else {
      this.pinned = [entry, ...this.pinned].slice(0, Math.min(this.limit, 32));
      if (!this.items.includes(entry)) this.items = [entry, ...this.items];
    }
    this.trim();
    this.scheduleSave();
    this.notify();
  }

  setPaused(paused: boolean) {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) this.read?.cancel();
    this.notify();
  }

  undo() {
    const snap = this.undoSnapshot;
    if (!snap) return;
    this.io.cancel('undo');
    this.undoSnapshot = undefined;
    this.gen++;
    for (const [k, v] of snap.images) this.images.set(k, v);
    this.items = snap.items;
    this.pinned = snap.pinned;
    this.trim();
    this.saveNow();
    this.notify();
  }

  clear(item?: string) {
    this.read?.cancel();
    this.gen++;
    const shouldUndo = item === undefined || this.pinned.includes(item);
    if (shouldUndo) {
      this.undoSnapshot = {
        items: [...this.items],
        pinned: [...this.pinned],
        images: [...this.images.entries()],
      };
      this.io.after('undo', 6000, () => {
        this.expireUndo();
        if (!this.io.closed) this.notify();
      });
    }
    if (item === undefined) {
      // Keep pinned items intact when clearing recent history.
      this.items = [...this.pinned];
    } else {
      this.pinned = this.pinned.filter((entry) => entry !== item);
      this.items = this.items.filter((entry) => entry !== item);
    }
    this.trim(shouldUndo);
    this.saveNow();
    this.notify(item !== undefined ? {removed: item} : undefined);
  }

  destroy() {
    if (this.dirty && this.watcher) this.saveNow();
    this.expireUndo();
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
