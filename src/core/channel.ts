import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import type {Lifetime} from './lifetime';

export function address(name: string) {
  return Gio.UnixSocketAddress.new_with_type(
    [...new TextEncoder().encode(name)],
    Gio.UnixSocketAddressType.ABSTRACT,
  );
}

// The Shell owns a short-lived Linux socket. Only the exact GTK process it
// launched can receive personal data. No clipboard contents go in argv or env.
export class TrayChannel {
  readonly name = 'mirai-' + GLib.uuid_string_random();
  private service = new Gio.SocketService();
  private cancel = new Gio.Cancellable();
  private output?: Gio.OutputStream;
  private sending = false;
  private pending?: Uint8Array;
  private pid?: string;

  constructor(
    private life: Lifetime,
    private received: (message: string | null) => void,
  ) {
    const service = this.service;
    life.own(() => {
      this.cancel.cancel();
      service.stop();
      service.close();
    });
    service.add_address(address(this.name), Gio.SocketType.STREAM, Gio.SocketProtocol.DEFAULT, null);
    life.signal(
      service,
      service.connect('incoming', (_service, connection) => {
        const actual = String(connection.get_socket().get_credentials().get_unix_pid());
        if (life.closed || this.output || actual !== this.pid) {
          connection.close(null);
          return true;
        }
        service.stop();
        const input = new Gio.DataInputStream({base_stream: connection.get_input_stream()});
        this.output = connection.get_output_stream();
        life.own(() => {
          this.cancel.cancel();
          connection.close(null);
        });
        const read = () =>
          input.read_line_async(GLib.PRIORITY_DEFAULT, this.cancel, (_, result) => {
            if (life.closed) return;
            try {
              const [line] = input.read_line_finish_utf8(result);
              this.received(line);
              if (line !== null && !life.closed) read();
            } catch {
              this.received(null);
            }
          });
        read();
        this.flush();
        return true;
      }),
    );
    service.start();
  }

  attach(process: Gio.Subprocess) {
    this.pid = process.get_identifier() ?? undefined;
  }

  send(data: unknown) {
    this.pending = new TextEncoder().encode(JSON.stringify(data) + '\n');
    this.flush();
  }

  private flush() {
    if (this.life.closed || !this.pending || this.sending || !this.output) return;
    const bytes = this.pending;
    this.pending = undefined;
    this.sending = true;
    this.output.write_all_async(bytes, GLib.PRIORITY_DEFAULT, this.cancel, (stream, result) => {
      this.sending = false;
      if (this.life.closed) return;
      try {
        stream!.write_all_finish(result);
        this.flush();
      } catch {
        this.received(null);
      }
    });
  }
}
