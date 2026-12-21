import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const maxFrameBytes = 256 * 1024;
const priority = GLib.PRIORITY_DEFAULT_IDLE;

function readExact(stream: Gio.InputStream, size: number, cancel: Gio.Cancellable): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    const out = new Uint8Array(size);
    let offset = 0;
    const step = () => {
      if (cancel.is_cancelled()) {
        resolve(null);
        return;
      }
      stream.read_bytes_async(size - offset, priority, cancel, (_s, res) => {
        try {
          const chunk = stream.read_bytes_finish(res).get_data();
          if (!chunk || !chunk.length) {
            resolve(null);
            return;
          }
          out.set(chunk, offset);
          offset += chunk.length;
          if (offset >= size) resolve(out);
          else step();
        } catch {
          resolve(null);
        }
      });
    };
    step();
  });
}

// On-demand horizontal-flipped webcam mirror subprocess. Strictly stopped on
// drawer close, tab switch, privacy hide, or extension disable.
export class CameraMirror {
  private process?: Gio.Subprocess;
  private cancel?: Gio.Cancellable;
  private running = false;

  constructor(
    private path: string,
    private onFrame: (icon: Gio.Icon) => void,
    private onStatus: (message: string, failed?: boolean) => void,
  ) {}

  get active() {
    return this.running;
  }

  start() {
    if (this.running) return;
    this.running = true;
    const cancel = (this.cancel = new Gio.Cancellable());
    this.onStatus('Starting camera…', false);
    try {
      const proc = (this.process = Gio.Subprocess.new(
        ['python3', this.path + '/mirror.py'],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
      ));
      const stdout = proc.get_stdout_pipe();
      if (!stdout) {
        this.stop();
        this.onStatus('Camera preview unavailable.', true);
        return;
      }
      void (async () => {
        let gotFrame = false;
        while (!cancel.is_cancelled() && this.process === proc) {
          const header = await readExact(stdout, 4, cancel);
          if (!header) break;
          const length =
            ((header[0] << 24) >>> 0) + (header[1] << 16) + (header[2] << 8) + header[3];
          if (!length || length > maxFrameBytes) break;
          const body = await readExact(stdout, length, cancel);
          if (!body || cancel.is_cancelled() || this.process !== proc) break;
          gotFrame = true;
          this.onFrame(Gio.BytesIcon.new(new GLib.Bytes(body)));
        }
        if (!cancel.is_cancelled() && this.process === proc) {
          this.stop();
          this.onStatus(gotFrame ? 'Camera stopped.' : 'No camera detected.', !gotFrame);
        }
      })();
      proc.wait_async(cancel, (p, res) => {
        try {
          p!.wait_finish(res);
        } catch {
          /* ignore cancelled wait */
        }
      });
    } catch {
      this.stop();
      this.onStatus('Camera preview unavailable.', true);
    }
  }

  stop() {
    this.running = false;
    this.cancel?.cancel();
    this.cancel = undefined;
    if (this.process) {
      try {
        this.process.force_exit();
      } catch {
        /* ignore exited subprocess */
      }
      this.process = undefined;
    }
  }

  destroy() {
    this.stop();
  }
}
