import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import {albumTint, fallbackTint, type RGB} from '../core/surface';
import type {Web} from '../core/web';

const maxBytes = 4 * 1024 * 1024;
const priority = GLib.PRIORITY_LOW;

async function localBytes(file: Gio.File, cancel: Gio.Cancellable) {
  const info = await new Promise<Gio.FileInfo>((resolve, reject) => {
    file.query_info_async(
      'standard::size,standard::type',
      Gio.FileQueryInfoFlags.NONE,
      priority,
      cancel,
      (_, result) => {
        try {
          resolve(file.query_info_finish(result));
        } catch (e) {
          reject(e);
        }
      },
    );
  });
  const size = info.get_size();
  if (info.get_file_type() !== Gio.FileType.REGULAR || size <= 0 || size > maxBytes) return null;
  const stream = await new Promise<Gio.FileInputStream>((resolve, reject) => {
    file.read_async(priority, cancel, (_, result) => {
      try {
        resolve(file.read_finish(result));
      } catch (e) {
        reject(e);
      }
    });
  });
  try {
    const chunks: Uint8Array[] = [];
    let length = 0;
    while (!cancel.is_cancelled()) {
      const next = await new Promise<Uint8Array>((resolve, reject) => {
        stream.read_bytes_async(32768, priority, cancel, (_, res) => {
          try {
            resolve(stream.read_bytes_finish(res).get_data() ?? new Uint8Array());
          } catch (e) {
            reject(e);
          }
        });
      });
      if (!next.length) break;
      length += next.length;
      if (length > maxBytes) return null;
      chunks.push(next);
    }
    if (cancel.is_cancelled() || !length) return null;
    const data = new Uint8Array(length);
    let offset = 0;
    for (const part of chunks) {
      data.set(part, offset);
      offset += part.length;
    }
    return new GLib.Bytes(data);
  } finally {
    stream.close_async(priority, null, null);
  }
}

async function sample(input: Gio.InputStream, cancel: Gio.Cancellable) {
  try {
    const image = await new Promise<GdkPixbuf.Pixbuf>((resolve, reject) => {
      GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(input, 24, 24, true, cancel, (_, result) => {
        try {
          resolve(GdkPixbuf.Pixbuf.new_from_stream_finish(result));
        } catch (e) {
          reject(e);
        }
      });
    });
    return albumTint(image.get_pixels(), image.width, image.height, image.rowstride, image.n_channels);
  } finally {
    input.close_async(priority, null, null);
  }
}

// A single cancellable request supplies both St.Icons and the shared tint.
// Use only the artwork the player already supplied. No album lookup service.
export class Artwork {
  private uri = '';
  private fallback = new Gio.ThemedIcon({name: 'audio-x-generic-symbolic'});
  tint: RGB = fallbackTint;

  constructor(
    private web: Web,
    private display: (icon: Gio.Icon) => void,
    private repaint: () => void,
  ) {}

  update(uri: string) {
    if (uri === this.uri) return;
    this.uri = uri;
    this.web.cancel('artwork');
    this.tint = fallbackTint;
    this.display(this.fallback);
    const local = uri.startsWith('file:///');
    const remote = uri.startsWith('https://');
    if (!local && !remote) return;
    const file = local ? Gio.File.new_for_uri(uri) : null;
    void this.web.run(
      'artwork',
      async (cancel) => {
        const bytes = remote
          ? new GLib.Bytes(await this.web.bytes(uri, cancel, {maxBytes, publicOnly: true}))
          : await localBytes(file!, cancel);
        if (!bytes) return {bytes: null, tint: fallbackTint};
        const tint = await sample(Gio.MemoryInputStream.new_from_bytes(bytes), cancel);
        return {bytes, tint};
      },
      ({bytes, tint}) => {
        if (bytes) this.display(Gio.BytesIcon.new(bytes));
        this.tint = tint;
        this.repaint();
      },
      () => {
        // Unavailable or rejected art leaves the neutral surface and the themed icon.
      },
    );
  }
}
