import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export class AudioSpectrum {
  private proc?: Gio.Subprocess;
  private cancel?: Gio.Cancellable;
  private input?: Gio.DataInputStream;
  private active = false;
  private live = false;
  private unavailable = false;

  constructor(
    private path: string,
    private onLevels: (levels: number[]) => void,
    private onLive: (live: boolean) => void,
  ) {}

  setActive(active: boolean) {
    if (this.unavailable && active) return;
    if (active === this.active) return;
    this.active = active;
    if (!active) {
      this.stop();
      return;
    }
    this.start();
  }

  private start() {
    this.stop();
    const cancel = (this.cancel = new Gio.Cancellable());
    try {
      const proc = (this.proc = Gio.Subprocess.new(
        ['python3', this.path + '/spectrum.py'],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
      ));
      const stdout = proc.get_stdout_pipe();
      if (!stdout) {
        this.fail();
        return;
      }
      const input = (this.input = new Gio.DataInputStream({base_stream: stdout}));
      const readNext = () => {
        if (cancel.is_cancelled() || this.input !== input) return;
        input.read_line_async(GLib.PRIORITY_DEFAULT_IDLE, cancel, (_, res) => {
          if (cancel.is_cancelled() || this.input !== input) return;
          try {
            const [bytes] = input.read_line_finish_utf8(res);
            if (bytes === null) {
              this.fail();
              return;
            }
            const parts = bytes.split(',').map(Number);
            if (parts.length === 5 && parts.every((n) => Number.isFinite(n))) {
              if (!this.live) {
                this.live = true;
                this.onLive(true);
              }
              this.onLevels(parts);
            }
            readNext();
          } catch {
            if (!cancel.is_cancelled()) this.fail();
          }
        });
      };
      readNext();
    } catch {
      this.fail();
    }
  }

  private fail() {
    this.unavailable = true;
    this.active = false;
    this.stop();
  }

  private stop() {
    this.cancel?.cancel();
    this.cancel = undefined;
    if (this.input) {
      try {
        this.input.close(null);
      } catch {
        /* ignore close errors */
      }
      this.input = undefined;
    }
    if (this.proc) {
      this.proc.force_exit();
      this.proc = undefined;
    }
    if (this.live) {
      this.live = false;
      this.onLive(false);
    }
  }

  destroy() {
    this.active = false;
    this.stop();
  }
}
