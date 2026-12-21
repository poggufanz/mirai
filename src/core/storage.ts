import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const priority = GLib.PRIORITY_LOW;

type PendingOp =
  | {kind: 'write'; bytes: Uint8Array; waiters: {resolve: () => void; reject: (e: unknown) => void}[]}
  | {kind: 'delete'; waiters: {resolve: () => void; reject: (e: unknown) => void}[]};

const queues = new Map<string, {running: boolean; next?: PendingOp}>();
const pathGen = new Map<string, number>();

function bumpGen(path: string) {
  pathGen.set(path, (pathGen.get(path) ?? 0) + 1);
}

function hardenDirPermissions(dirPath: string) {
  const root = GLib.build_filenamev([GLib.get_user_data_dir(), 'mirai']);
  try {
    GLib.mkdir_with_parents(dirPath, 0o700);
  } catch {
    /* ignore mkdir error */
  }
  let cur = dirPath;
  for (let i = 0; i < 6 && cur; i++) {
    try {
      GLib.chmod(cur, 0o700);
    } catch {
      /* ignore chmod error */
    }
    if (cur === root) break;
    const parent = GLib.path_get_dirname(cur);
    if (!parent || parent === cur || !parent.startsWith(root)) break;
    cur = parent;
  }
}

function ensureDirAsync(dirPath: string): Promise<void> {
  hardenDirPermissions(dirPath);
  return Promise.resolve();
}

function drain(path: string) {
  const slot = queues.get(path);
  if (!slot || slot.running) return;
  const op = slot.next;
  if (!op) {
    queues.delete(path);
    return;
  }
  slot.next = undefined;
  slot.running = true;
  const finish = (err?: unknown) => {
    slot.running = false;
    for (const w of op.waiters) {
      if (err) w.reject(err);
      else w.resolve();
    }
    drain(path);
  };
  const file = Gio.File.new_for_path(path);
  if (op.kind === 'delete') {
    file.delete_async(priority, null, (_f, res) => {
      try {
        file.delete_finish(res);
      } catch {
        /* missing file is fine */
      }
      finish();
    });
    return;
  }
  const parent = file.get_parent()?.get_path();
  const runWrite = () => {
    file.replace_contents_bytes_async(
      new GLib.Bytes(op.bytes),
      null,
      false,
      Gio.FileCreateFlags.REPLACE_DESTINATION | Gio.FileCreateFlags.PRIVATE,
      null,
      (_f, res) => {
        try {
          file.replace_contents_finish(res);
          try {
            GLib.chmod(path, 0o600);
          } catch {
            /* ignore chmod error */
          }
          finish();
        } catch (err) {
          finish(err);
        }
      },
    );
  };
  if (parent) void ensureDirAsync(parent).then(runWrite);
  else runWrite();
}

function enqueue(path: string, op: {kind: 'write'; bytes: Uint8Array} | {kind: 'delete'}): Promise<void> {
  bumpGen(path);
  let slot = queues.get(path);
  if (!slot) {
    slot = {running: false};
    queues.set(path, slot);
  }
  return new Promise((resolve, reject) => {
    if (slot!.next) {
      // Coalesce superseded writes or cancels cleanly.
      const prev = slot!.next;
      prev.waiters.push({resolve, reject});
      slot!.next = {...op, waiters: prev.waiters};
    } else {
      slot!.next = {...op, waiters: [{resolve, reject}]};
    }
    drain(path);
  });
}

export function readFileBytes(path: string, cancel?: Gio.Cancellable): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    const file = Gio.File.new_for_path(path);
    file.load_contents_async(cancel ?? null, (_f, res) => {
      try {
        const [ok, data] = file.load_contents_finish(res);
        resolve(ok && data ? data : null);
      } catch {
        resolve(null);
      }
    });
  });
}

export async function readFileText(path: string, cancel?: Gio.Cancellable): Promise<string | null> {
  const bytes = await readFileBytes(path, cancel);
  if (!bytes) return null;
  try {
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

export function writeFileBytes(path: string, bytes: Uint8Array): Promise<void> {
  return enqueue(path, {kind: 'write', bytes}).catch(() => {
    /* Persistence is best-effort on read-only homes. */
  });
}

export function writeFileText(path: string, text: string): Promise<void> {
  return writeFileBytes(path, new TextEncoder().encode(text));
}

export function deleteFile(path: string): Promise<void> {
  return enqueue(path, {kind: 'delete'}).catch(() => {
    /* Ignore cleanup errors. */
  });
}

export function wipeDir(dirPath: string): Promise<void> {
  const prefix = dirPath.endsWith('/') ? dirPath : dirPath + '/';
  for (const key of queues.keys()) {
    if (key.startsWith(prefix)) void enqueue(key, {kind: 'delete'});
  }
  return new Promise((resolve) => {
    const dir = Gio.File.new_for_path(dirPath);
    dir.enumerate_children_async(
      'standard::name',
      Gio.FileQueryInfoFlags.NONE,
      priority,
      null,
      (_d, res) => {
        let enumerator: Gio.FileEnumerator;
        try {
          enumerator = dir.enumerate_children_finish(res);
        } catch {
          resolve();
          return;
        }
        const removeBatch = () => {
          enumerator.next_files_async(32, priority, null, (_e, batchRes) => {
            let infos: Gio.FileInfo[];
            try {
              infos = enumerator.next_files_finish(batchRes);
            } catch {
              enumerator.close_async(priority, null, null);
              resolve();
              return;
            }
            if (!infos.length) {
              enumerator.close_async(priority, null, null);
              resolve();
              return;
            }
            const tasks = infos.map((info) => {
              const childPath = GLib.build_filenamev([dirPath, info.get_name()]);
              return deleteFile(childPath);
            });
            void Promise.all(tasks).then(removeBatch);
          });
        };
        removeBatch();
      },
    );
  });
}

export function uriExists(uri: string, cancel?: Gio.Cancellable): Promise<boolean> {
  return new Promise((resolve) => {
    let file: Gio.File;
    try {
      file = Gio.File.new_for_uri(uri);
    } catch {
      resolve(false);
      return;
    }
    file.query_info_async('standard::type', Gio.FileQueryInfoFlags.NONE, priority, cancel ?? null, (_f, res) => {
      try {
        file.query_info_finish(res);
        resolve(true);
      } catch {
        resolve(false);
      }
    });
  });
}

export function storageGeneration(path: string) {
  return pathGen.get(path) ?? 0;
}
