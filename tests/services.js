// Bundled separately and only run by scripts/services.sh on a private D-Bus.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {credential, storeCredential} from '../src/core/accounts';
import {checkRelease, transform} from '../src/core/process';
import {aiEndpointUrl, calendarLink, modelUrl, networkStatus, Web, WebError, readEvents} from '../src/core/web';

function check(value, message) {
  if (!value) throw new Error(message);
}
async function rejected(work) {
  try {
    await work();
  } catch {
    return;
  }
  throw new Error('Expected rejection');
}

const cancel = new Gio.Cancellable();
const web = new Web();
check(
  GLib.getenv('MIRAI_SERVICE_TEST') === GLib.get_home_dir() &&
    GLib.get_home_dir().startsWith('/tmp/mirai-test-'),
  'Refusing to use a real session',
);
for (const service of ['gemini', 'openai', 'calendar']) {
  check((await credential(service, cancel)) === null, 'Expected empty test keyring');
  const value = 'fixture-' + service + '-' + GLib.uuid_string_random();
  await storeCredential(service, value, cancel);
  check((await credential(service, cancel)) === value, 'Keyring read failed');
  await storeCredential(service, '', cancel);
  check((await credential(service, cancel)) === null, 'Keyring remove failed');
}
print('Secret Service temporary store, lookup and delete passed');
check((await checkRelease(cancel)) === '999.5.0', 'Private release check failed');
print('Offline private release command and tag check passed');

check(
  calendarLink('https://calendar.google.com/calendar/ical/example%40invalid.test/private-example/basic.ics'),
  'Valid Google iCal link rejected',
);
check(calendarLink('webcal://cal.example.com/team/basic.ics'), 'Valid webcal link rejected');
check(calendarLink('https://nextcloud.example.org/remote.php/dav/basic.ics'), 'Generic HTTPS iCal rejected');
check(!calendarLink('https://localhost/calendar.ics'), 'Localhost calendar allowed');
check(!calendarLink('https://127.0.0.1/calendar.ics'), 'Loopback calendar allowed');
check(!calendarLink('https://192.168.1.1/calendar.ics'), 'Private calendar allowed');
check(!calendarLink('https://user:pass@cal.example.com/calendar.ics'), 'Credentialed calendar allowed');
check(!calendarLink('http://calendar.google.com/calendar/ical/id/public/basic.ics'), 'Unencrypted calendar');
check(
  aiEndpointUrl('ollama', '') === 'http://127.0.0.1:11434/v1/chat/completions',
  'Default Ollama endpoint failed',
);
check(
  aiEndpointUrl('ollama', 'http://localhost:11434/v1') === 'http://localhost:11434/v1/chat/completions',
  'Localhost Ollama endpoint failed',
);
await rejected(() => aiEndpointUrl('ollama', 'http://192.168.1.50:11434/v1'));
await rejected(() => aiEndpointUrl('ollama', 'https://remote.example.com/v1'));
check(
  aiEndpointUrl('openai', '') === 'https://api.openai.com/v1/chat/completions',
  'Default OpenAI endpoint failed',
);
await rejected(() => aiEndpointUrl('openai', 'http://api.openai.com/v1'));
await rejected(() => aiEndpointUrl('openai', 'https://127.0.0.1/v1'));
check(modelUrl('gemini-flash-latest').endsWith('gemini-flash-latest'), 'Model URL failed');
check(
  modelUrl('gemini-2.5-flash', 'vertex') ===
    'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash',
  'Vertex endpoint failed',
);
await rejected(() => modelUrl('gemini-flash-latest', 'invalid'));
await rejected(() => modelUrl('gemini-test?query'));
await rejected(() => web.get('http://invalid.test/', cancel));
await rejected(() => web.get('http://invalid.test/', cancel, {localOnly: true}));
await rejected(() => web.get('https://invalid.test/', cancel, {key: 'example-placeholder'}));
check(networkStatus(403).includes('Access') && networkStatus(429).includes('limit'), 'Network errors');
const output = [];
await web.run(
  'test',
  async () => {
    throw new Error('secret placeholder');
  },
  null,
  (message) => output.push(message),
);
await web.run(
  'test',
  async () => {
    throw new WebError('User-facing');
  },
  null,
  (message) => output.push(message),
);
check(!output[0].includes('placeholder') && output[1] === 'User-facing', 'Private error exposed');
const old = web.run(
  'test',
  async () => 'old',
  (value) => output.push(value),
  null,
);
await web.run(
  'test',
  async () => 'new',
  (value) => output.push(value),
  null,
);
await old;
check(!output.includes('old') && output.includes('new'), 'Stale response');
web.destroy();
const echo = ['python3', '-c', 'import sys; sys.stdout.buffer.write(sys.stdin.buffer.read())'];
check(
  (await transform(echo, new GLib.Bytes(new TextEncoder().encode('Halo 🌙')), cancel)) === 'Halo 🌙',
  'Binary stdin',
);
const slow = ['python3', '-c', 'import time; time.sleep(8)'];
await rejected(() => transform(slow, '', cancel, 90));
const request = transform(slow, '', cancel);
cancel.cancel();
await rejected(() => request);
await rejected(() => transform(echo, '', cancel));
print('URL restrictions, error handling, stale replies, binary pipes, timeout and cancel passed');

const events = [];
const data = (text) => Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(new TextEncoder().encode(text)));
const line = 'data: {"message":"';
const split = ' '.repeat(32767 - line.length);
await readEvents(
  data(line + split + '🌙"}\r\n\r\ndata: {"message":"Halo"}\n\ndata: [DONE]\n\ndata: X\n'),
  new Gio.Cancellable(),
  (e) => events.push(e.message),
  65536,
);
check(events.length === 2 && events[0].trim() === '🌙' && events[1] === 'Halo', 'UTF-8 stream split');
await rejected(() => readEvents(data('data: ' + 'x'.repeat(2200)), new Gio.Cancellable(), () => {}, 1024));
await rejected(() => readEvents(data('data: invalid\n'), new Gio.Cancellable(), () => {}, 1024));
print('Bounded UTF-8 streaming, oversized response and malformed event handling passed');
