import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {newerVersion, releaseApiUrl} from './releases';

// Prefer GitHub's public releases API when a fetcher is supplied, falling back to gh CLI.
export async function checkRelease(
  cancel: Gio.Cancellable,
  fetch?: (url: string, cancel: Gio.Cancellable) => Promise<string>,
) {
  if (fetch) {
    try {
      const body = await fetch(releaseApiUrl, cancel);
      const data = JSON.parse(body) as {tag_name?: unknown};
      if (typeof data.tag_name !== 'string') throw new Error('Unrecognised release');
      return newerVersion(data.tag_name);
    } catch (error) {
      if (cancel.is_cancelled()) throw error;
      // Fall back to gh CLI when the public API is rate-limited or unreachable.
    }
  }
  const tag = await transform(
    [
      'gh',
      'release',
      'view',
      '--repo',
      'github.com/poggufanz/mirai',
      '--json',
      'tagName',
      '--jq',
      '.tagName',
    ],
    '',
    cancel,
    15000,
  );
  return newerVersion(tag);
}

// Bounded subprocess requests, with no private input in the command line.
export function transform(
  argv: string[],
  input: string | GLib.Bytes,
  cancel: Gio.Cancellable,
  timeout = 10000,
) {
  return new Promise<string>((resolve, reject) => {
    if (cancel.is_cancelled()) {
      reject(new Error('Cancelled'));
      return;
    }
    const proc = Gio.Subprocess.new(
      argv,
      Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
    );
    let expired = false;
    const timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeout, () => {
      expired = true;
      proc.force_exit();
      return GLib.SOURCE_REMOVE;
    });
    const abort = cancel.connect(() => proc.force_exit());
    const bytes = typeof input === 'string' ? new GLib.Bytes(new TextEncoder().encode(input)) : input;
    proc.communicate_async(bytes, cancel, (_, result) => {
      if (!expired) GLib.Source.remove(timer);
      if (abort) cancel.disconnect(abort);
      try {
        const [success, out] = proc.communicate_finish(result);
        if (!success || !proc.get_successful() || expired) throw new Error();
        resolve(new TextDecoder().decode(out?.get_data() ?? new Uint8Array()));
      } catch {
        reject(new Error('Local helper failed'));
      }
    });
  });
}
