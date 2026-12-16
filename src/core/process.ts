import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {newerVersion} from './releases';

// The GitHub CLI handles access to the private repository. Only the tag is read.
export async function checkRelease(cancel: Gio.Cancellable) {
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
