import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import {credential} from './accounts';
import {isLoopbackUrl, isPublicIp, normalizeCalendarUrl, publicHttpsHost} from './url';

export type HttpCache = {
  etag?: string;
  lastModified?: string;
  expires?: number;
  notModified?: boolean;
};

export type RequestOptions = {
  key?: string;
  bearer?: string;
  localOnly?: boolean;
  body?: unknown;
  event?: (json: unknown) => void;
  maxBytes?: number;
  publicOnly?: boolean;
  cache?: HttpCache;
};

export type WebRecovery = 'config' | 'retry';

export class WebError extends Error {
  constructor(
    message: string,
    readonly recovery?: WebRecovery,
  ) {
    super(message);
  }
}

export function statusRecovery(status: number): WebRecovery {
  if (status === 400 || status === 401 || status === 403) return 'config';
  return 'retry';
}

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
  if (!/^gemini-[a-zA-Z0-9._-]{1,100}$/.test(name))
    throw new WebError('Choose a valid Gemini model name.', 'config');
  if (provider === 'vertex') return vertex + (name === 'gemini-flash-latest' ? 'gemini-3.8-flash' : name);
  if (provider !== 'studio') throw new WebError('Select a Gemini provider.', 'config');
  return studio + name;
}

export function aiEndpointUrl(provider: string, endpoint: string): string {
  const trimmed = endpoint.trim().replace(/\/+$/, '');
  if (provider === 'ollama') {
    const base = trimmed || 'http://127.0.0.1:11434/v1';
    const url = base.endsWith('/chat/completions') ? base : base + '/chat/completions';
    if (!isLoopbackUrl(url))
      throw new WebError('Use a local http://127.0.0.1 or http://localhost address for Ollama.', 'config');
    return url;
  }
  if (provider === 'openai') {
    const base = trimmed || 'https://api.openai.com/v1';
    const url = base.endsWith('/chat/completions') ? base : base + '/chat/completions';
    if (!publicHttpsHost(url))
      throw new WebError('Use a public HTTPS endpoint for OpenAI-compatible APIs.', 'config');
    return url;
  }
  throw new WebError('Select an AI provider.', 'config');
}

export function calendarLink(url: string) {
  return normalizeCalendarUrl(url) !== null;
}

const userAgent = 'Mirai/2.11 (GNOME Shell; https://github.com/poggufanz/mirai)';

export class Web {
  readonly credential = credential;
  private session = new Soup.Session({
    timeout: 25,
    idle_timeout: 30,
    user_agent: userAgent,
  });
  private publicSessions = new Map<string, {session: Soup.Session; expires: number}>();
  private running = new Map<string, Gio.Cancellable>();
  private closed = false;

  private async pinnedSession(url: string, cancel: Gio.Cancellable) {
    const host = publicHttpsHost(url);
    if (!host) throw new WebError('Invalid address.');
    let port = 443;
    try {
      const uri = GLib.Uri.parse(url, GLib.UriFlags.NONE);
      if (uri.get_port() > 0) port = uri.get_port();
    } catch {
      throw new WebError('Invalid address.');
    }
    const key = host + ':' + port;
    const now = Date.now();
    const cached = this.publicSessions.get(key);
    if (cached && cached.expires > now) {
      this.publicSessions.delete(key);
      this.publicSessions.set(key, cached);
      return cached.session;
    }
    if (cached) {
      this.publicSessions.delete(key);
      cached.session.abort();
    }
    const addresses = await new Promise<Gio.InetAddress[]>((resolve, reject) => {
      Gio.Resolver.get_default().lookup_by_name_async(host, cancel, (resolver, res) => {
        try {
          resolve(resolver?.lookup_by_name_finish(res) ?? []);
        } catch {
          reject(new WebError('Invalid address.'));
        }
      });
    });
    if (cancel.is_cancelled() || this.closed) throw new WebError('Request cancelled.');
    if (!addresses.length || addresses.some((a) => !isPublicIp(a.to_string() ?? '')))
      throw new WebError('Invalid address.');
    const existing = this.publicSessions.get(key);
    if (existing && existing.expires > Date.now()) return existing.session;
    const pinned = Gio.InetSocketAddress.new(addresses[0], port);
    const session = new Soup.Session({
      remote_connectable: pinned,
      timeout: 25,
      idle_timeout: 30,
      user_agent: userAgent,
    });
    this.publicSessions.set(key, {session, expires: Date.now() + 60000});
    if (this.publicSessions.size > 12) {
      const oldestKey = this.publicSessions.keys().next().value;
      if (oldestKey !== undefined) {
        this.publicSessions.get(oldestKey)?.session.abort();
        this.publicSessions.delete(oldestKey);
      }
    }
    return session;
  }

  cancel(id: string) {
    this.running.get(id)?.cancel();
    this.running.delete(id);
  }

  async run<T>(
    id: string,
    work: (cancel: Gio.Cancellable) => Promise<T>,
    done: (value: T) => void,
    failed: (message: string, recovery?: WebRecovery) => void,
  ) {
    if (this.closed) return;
    this.cancel(id);
    const cancel = new Gio.Cancellable();
    this.running.set(id, cancel);
    try {
      const result = await work(cancel);
      if (!cancel.is_cancelled()) done(result);
    } catch (error) {
      if (!cancel.is_cancelled())
        failed(messageFor(error), error instanceof WebError ? (error.recovery ?? 'retry') : 'retry');
    } finally {
      if (this.running.get(id) === cancel) this.running.delete(id);
    }
  }

  async get(url: string, cancel: Gio.Cancellable, options: RequestOptions = {}) {
    const bytes = await this.bytes(url, cancel, options);
    return new TextDecoder().decode(bytes);
  }

  async bytes(url: string, cancel: Gio.Cancellable, options: RequestOptions = {}) {
    const allowLoopback = !!options.localOnly && isLoopbackUrl(url);
    if ((!url.startsWith('https://') && !allowLoopback) || this.closed || cancel.is_cancelled())
      throw new WebError('Request cancelled.');
    let activeSession = this.session;
    const isPinned = !!options.publicOnly;
    if (isPinned) activeSession = await this.pinnedSession(url, cancel);
    const msg = Soup.Message.new(options.body ? 'POST' : 'GET', url);
    if (!msg) throw new WebError('Invalid address.');
    msg.add_flags(Soup.MessageFlags.NO_REDIRECT);
    if (isPinned) {
      msg.connect('network-event', () => {
        const remote = msg.get_remote_address();
        if (remote instanceof Gio.InetSocketAddress && !isPublicIp(remote.get_address().to_string() ?? ''))
          activeSession.abort();
      });
    }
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
        throw new WebError('Check your Gemini key.', 'config');
      msg.get_request_headers().append('x-goog-api-key', options.key);
    }
    if (options.bearer) {
      const validTarget = allowLoopback || publicHttpsHost(url) !== null;
      if (
        !validTarget ||
        /[\s\r\n\0]/.test(options.bearer) ||
        options.bearer.length < 6 ||
        options.bearer.length > 512
      )
        throw new WebError('Check your API key.', 'config');
      msg.get_request_headers().append('Authorization', 'Bearer ' + options.bearer);
    }
    if (options.body)
      msg.set_request_body_from_bytes(
        'application/json',
        new GLib.Bytes(new TextEncoder().encode(JSON.stringify(options.body))),
      );
    const input = await new Promise<Gio.InputStream>((resolve, reject) => {
      activeSession.send_async(msg, priority, cancel, (_, res) => {
        try {
          resolve(activeSession.send_finish(res));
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
      if (msg.status_code !== 200)
        throw new WebError(networkStatus(msg.status_code), statusRecovery(msg.status_code));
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
    for (const {session} of this.publicSessions.values()) session.abort();
    this.publicSessions.clear();
    this.session.abort();
  }
}
