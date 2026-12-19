import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export class AudioSpectrum {
  private proc?: Gio.Subprocess;
  private cancel?: Gio.Cancellable;
  private input?: Gio.DataInputStream;
  private active = false;
  private live = false;
  private failures = 0;
  private retryTimer = 0;
  private stopTimer = 0;
  private killTimer = 0;

  constructor(
    private path: string,
    private onLevels: (levels: number[]) => void,
    private onLive: (live: boolean) => void,
  ) {}

  reset() {
    this.failures = 0;
    this.clearTimer('retry');
    if (this.active && !this.proc) this.start();
  }

  private clearTimer(kind: 'retry' | 'stop' | 'kill') {
    if (kind === 'retry' && this.retryTimer) {
      GLib.Source.remove(this.retryTimer);
      this.retryTimer = 0;
    } else if (kind === 'stop' && this.stopTimer) {
      GLib.Source.remove(this.stopTimer);
      this.stopTimer = 0;
    } else if (kind === 'kill' && this.killTimer) {
      GLib.Source.remove(this.killTimer);
      this.killTimer = 0;
    }
  }

  setActive(active: boolean) {
    if (active) {
      this.clearTimer('stop');
      if (this.active) {
        if (!this.proc && !this.retryTimer && this.failures < 5) this.start();
        return;
      }
      this.active = true;
      if (this.proc) return;
      if (this.failures < 5) this.start();
      return;
    }
    this.clearTimer('retry');
    if (!this.active) return;
    this.active = false;
    if (!this.proc) return;
    // Debounce teardown so brief HUD flashes or overview toggles do not thrash Python/GStreamer.
    this.clearTimer('stop');
    this.stopTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 600, () => {
      this.stopTimer = 0;
      if (!this.active) this.stop(false);
      return GLib.SOURCE_REMOVE;
    });
  }

  private start() {
    this.clearTimer('retry');
    this.stop(true);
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
              this.failures = 0;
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
    this.failures++;
    this.stop(true);
    if (this.active && this.failures <= 5) {
      const delay = Math.min(30000, 2000 * 2 ** (this.failures - 1));
      this.clearTimer('retry');
      this.retryTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
        this.retryTimer = 0;
        if (this.active && !this.proc) this.start();
        return GLib.SOURCE_REMOVE;
      });
    }
  }

  private stop(immediate: boolean) {
    this.clearTimer('kill');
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
    const proc = this.proc;
    this.proc = undefined;
    if (proc) {
      if (immediate) {
        proc.force_exit();
      } else {
        try {
          proc.send_signal(15);
        } catch {
          proc.force_exit();
        }
        this.killTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
          this.killTimer = 0;
          try {
            if (!proc.get_if_exited()) proc.force_exit();
          } catch {
            /* already exited */
          }
          return GLib.SOURCE_REMOVE;
        });
      }
    }
    if (this.live) {
      this.live = false;
      this.onLive(false);
    }
  }

  destroy() {
    this.active = false;
    this.clearTimer('retry');
    this.clearTimer('stop');
    this.clearTimer('kill');
    this.stop(true);
  }
}
