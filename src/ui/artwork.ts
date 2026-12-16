import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import {albumTint, fallbackTint, type RGB} from '../core/surface';
import type {Web} from '../core/web';

const maxBytes = 4 * 1024 * 1024;
const priority = GLib.PRIORITY_LOW;

async function localStream(file: Gio.File, cancel: Gio.Cancellable) {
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
  if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_size() > maxBytes) return;
  return new Promise<Gio.FileInputStream>((resolve, reject) => {
    file.read_async(priority, cancel, (_, result) => {
      try {
        resolve(file.read_finish(result));
      } catch (e) {
        reject(e);
      }
    });
  });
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
    const local = uri.startsWith('file:///');
    const remote = uri.startsWith('https://');
    const file = local || uri.startsWith('http://') ? Gio.File.new_for_uri(uri) : null;
    this.display(file ? new Gio.FileIcon({file}) : this.fallback);
    if (!local && !remote) return;
    void this.web.run(
      'artwork',
      async (cancel) => {
        const bytes = remote ? new GLib.Bytes(await this.web.bytes(uri, cancel, {maxBytes})) : null;
        const stream = bytes ? Gio.MemoryInputStream.new_from_bytes(bytes) : await localStream(file!, cancel);
        const tint = stream ? await sample(stream, cancel) : fallbackTint;
        return {bytes, tint};
      },
      ({bytes, tint}) => {
        if (bytes) this.display(Gio.BytesIcon.new(bytes));
        this.tint = tint;
        this.repaint();
      },
      () => {
        // Unavailable art leaves the neutral surface and the themed icon.
      },
    );
  }
}
