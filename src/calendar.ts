// Parse recurrences outside GNOME Shell. Input and output never touch disk.
import GioUnix from 'gi://GioUnix';
import {parseCalendar} from './core/ical';

try {
  const input = new GioUnix.InputStream({fd: 0, close_fd: false});
  const chunks = [];
  let size = 0;
  for (;;) {
    const bytes = input.read_bytes(65536, null).get_data();
    if (!bytes?.length) break;
    if ((size += bytes.length) > 16 * 1024 * 1024) throw Error();
    chunks.push(bytes);
  }
  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  const now = Date.now();
  const from = now - 60 * 86400000;
  const until = now + 366 * 86400000;
  const text = new TextDecoder().decode(data);
  if (text.trimStart().startsWith('{')) {
    const payload = JSON.parse(text) as {feeds?: {id: string; data: string}[]};
    if (Array.isArray(payload.feeds)) {
      const results: Record<string, {events?: unknown[]; error?: string}> = {};
      for (const feed of payload.feeds) {
        if (!feed || typeof feed.id !== 'string' || typeof feed.data !== 'string') continue;
        try {
          results[feed.id] = {events: parseCalendar(feed.data, from, until)};
        } catch {
          results[feed.id] = {error: 'Invalid iCal feed'};
        }
      }
      print(JSON.stringify({results}));
    } else {
      print('null');
    }
  } else {
    print(JSON.stringify(parseCalendar(text, from, until)));
  }
} catch {
  print('null');
}
