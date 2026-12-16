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
    if ((size += bytes.length) > 8 * 1024 * 1024) throw Error();
    chunks.push(bytes);
  }
  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  const now = Date.now();
  print(
    JSON.stringify(parseCalendar(new TextDecoder().decode(data), now - 60 * 86400000, now + 366 * 86400000)),
  );
} catch {
  print('null');
}
