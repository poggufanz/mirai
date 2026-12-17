import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import {credential} from './accounts';
import {isPublicIp, publicHttpsHost} from './url';

export type HttpCache = {
  etag?: string;
  lastModified?: string;
  expires?: number;
  notModified?: boolean;
};

export type RequestOptions = {
  key?: string;
  body?: unknown;
  event?: (json: unknown) => void;
  maxBytes?: number;
  publicOnly?: boolean;
  cache?: HttpCache;
};

export class WebError extends Error {}

// Do not include URLs, keys, response bodies or transport errors in logs.
export function networkStatus(status: number) {
  if (status === 401 || status === 403 || status === 400)
    return 'Access denied. Check the key or private link.';
  if (status === 404) return 'No matching data was found.';
  if (status === 429) return 'Request limit reached. Try again later.';
  if (status >= 500) return 'Service temporarily unavailable.';
  return 'Could not connect. Check the network and try again.';
}

export function messageFor(error: unknown) {
  return error instanceof WebError ? error.message : networkStatus(0);
}

const priority = GLib.PRIORITY_DEFAULT;
function readBytes(input: Gio.InputStream, cancel: Gio.Cancellable) {
  return new Promise<Uint8Array>((resolve, reject) => {
    input.read_bytes_async(32768, priority, cancel, (_source, res) => {
      try {
        resolve(input.read_bytes_finish(res).get_data() ?? new Uint8Array());
      } catch {
        reject(new WebError(networkStatus(0)));
      }
    });
  });
}

// Read raw bytes before splitting SSE lines. This bounds even a line with no
// newline and keeps characters intact across network packet boundaries.
export async function readEvents(
  input: Gio.InputStream,
  cancel: Gio.Cancellable,
  event: (value: unknown) => void,
  limit: number,
) {
  const decoder = new TextDecoder();
  const buffer = new Uint8Array(limit);
  let length = 0,
    start = 0;
  function line(end: number) {
    const value = decoder.decode(buffer.subarray(start, end));
    start = end + 1;
    if (!value.startsWith('data:')) return false;
    const data = value.slice(5).trim();
    if (data === '[DONE]') return true;
    if (data && !cancel.is_cancelled()) {
      let json: unknown;
      try {
        json = JSON.parse(data);
      } catch {
        throw new WebError('The service sent an invalid response.');
      }
      event(json);
    }
    return false;
  }
  while (!cancel.is_cancelled()) {
    const next = await readBytes(input, cancel);
    if (!next.length) {
      if (length > start) line(length);
      break;
    }
    if (length + next.length > limit) throw new WebError('The response was too large.');
    buffer.set(next, length);
    for (let i = 0; i < next.length; i++) if (next[i] === 10 && line(length + i)) return;
    length += next.length;
  }
}

const studio = 'https://generativelanguage.googleapis.com/v1beta/models/';
const vertex = 'https://aiplatform.googleapis.com/v1/publishers/google/models/';
export function modelUrl(name: string, provider = 'studio') {
  if (!/^gemini-[a-zA-Z0-9._-]{1,100}$/.test(name)) throw new WebError('Choose a valid Gemini model name.');
  if (provider === 'vertex') return vertex + (name === 'gemini-flash-latest' ? 'gemini-3.8-flash' : name);
  if (provider !== 'studio') throw new WebError('Select a Gemini provider.');
  return studio + name;
}

export function calendarLink(url: string) {
  return /^https:\/\/calendar\.google\.com\/calendar\/ical\/[^/?#\s]+\/(?:private-[A-Za-z0-9_-]+|public)\/(?:basic|full)\.ics$/.test(
    url,
  );
}

export class Web {
  readonly credential = credential;
  private session = new Soup.Session({
    timeout: 25,
    idle_timeout: 30,
    user_agent: 'Mirai/2.5 (GNOME Shell; https://github.com/poggufanz/mirai)',
  });
  private running = new Map<string, Gio.Cancellable>();
  private closed = false;

  cancel(id: string) {
    this.running.get(id)?.cancel();
    this.running.delete(id);
  }

  async run<T>(
    id: string,
    work: (cancel: Gio.Cancellable) => Promise<T>,
    done: (value: T) => void,
    failed: (message: string) => void,
  ) {
    if (this.closed) return;
    this.cancel(id);
    const cancel = new Gio.Cancellable();
    this.running.set(id, cancel);
    try {
      const result = await work(cancel);
      if (!cancel.is_cancelled()) done(result);
    } catch (error) {
      if (!cancel.is_cancelled()) failed(messageFor(error));
    } finally {
      if (this.running.get(id) === cancel) this.running.delete(id);
    }
  }

  async get(url: string, cancel: Gio.Cancellable, options: RequestOptions = {}) {
    const bytes = await this.bytes(url, cancel, options);
    return new TextDecoder().decode(bytes);
  }

  async bytes(url: string, cancel: Gio.Cancellable, options: RequestOptions = {}) {
    if (!url.startsWith('https://') || this.closed || cancel.is_cancelled())
      throw new WebError('Request cancelled.');
    if (options.publicOnly) {
      const host = publicHttpsHost(url);
      if (!host) throw new WebError('Invalid address.');
      const addresses = await new Promise<Gio.InetAddress[]>((resolve, reject) => {
        Gio.Resolver.get_default().lookup_by_name_async(host, cancel, (resolver, res) => {
          try {
            resolve(resolver?.lookup_by_name_finish(res) ?? []);
          } catch {
            reject(new WebError('Invalid address.'));
          }
        });
      });
      if (!addresses.length || addresses.some((a) => !isPublicIp(a.to_string() ?? '')))
        throw new WebError('Invalid address.');
    }
    const msg = Soup.Message.new(options.body ? 'POST' : 'GET', url);
    if (!msg) throw new WebError('Invalid address.');
    msg.add_flags(Soup.MessageFlags.NO_REDIRECT);
    if (options.cache) {
      options.cache.notModified = false;
      const reqHeaders = msg.get_request_headers();
      if (options.cache.etag) reqHeaders.append('If-None-Match', options.cache.etag);
      if (options.cache.lastModified) reqHeaders.append('If-Modified-Since', options.cache.lastModified);
    }
    if (options.key) {
      if (
        (!url.startsWith(studio) && !url.startsWith(vertex)) ||
        !/^[a-zA-Z0-9_-]{10,256}$/.test(options.key)
      )
        throw new WebError('Check your Gemini key.');
      msg.get_request_headers().append('x-goog-api-key', options.key);
    }
    if (options.body)
      msg.set_request_body_from_bytes(
        'application/json',
        new GLib.Bytes(new TextEncoder().encode(JSON.stringify(options.body))),
      );
    const input = await new Promise<Gio.InputStream>((resolve, reject) => {
      this.session.send_async(msg, priority, cancel, (_, res) => {
        try {
          resolve(this.session.send_finish(res));
        } catch {
          reject(new WebError(networkStatus(0)));
        }
      });
    });
    try {
      const headers = msg.get_response_headers();
      if (options.cache) {
        const etag = headers.get_one('ETag');
        const lastModified = headers.get_one('Last-Modified');
        const rawExpires = headers.get_one('Expires');
        const parsedExpires = rawExpires ? Date.parse(rawExpires) : NaN;
        if (etag) options.cache.etag = etag;
        if (lastModified) options.cache.lastModified = lastModified;
        if (Number.isFinite(parsedExpires)) options.cache.expires = parsedExpires;
        if (msg.status_code === 304) {
          options.cache.notModified = true;
          return new Uint8Array();
        }
      }
      if (msg.status_code !== 200) throw new WebError(networkStatus(msg.status_code));
      const max = options.maxBytes ?? 1024 * 1024;
      const tooLarge = () => new WebError('The response was too large.');
      if (headers.get_content_length() > max) throw tooLarge();
      let length = 0;
      if (options.event) {
        await readEvents(input, cancel, options.event, max);
        return new Uint8Array();
      }
      const chunks = [];
      while (!cancel.is_cancelled()) {
        const next = await readBytes(input, cancel);
        if (!next.length) break;
        if ((length += next.length) > max) throw tooLarge();
        chunks.push(next);
      }
      if (cancel.is_cancelled()) throw new WebError('Request cancelled.');
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const part of chunks) {
        bytes.set(part, offset);
        offset += part.length;
      }
      return bytes;
    } finally {
      input.close_async(priority, null, null);
    }
  }

  destroy() {
    this.closed = true;
    for (const key of this.running.keys()) this.cancel(key);
    this.session.abort();
  }
}
