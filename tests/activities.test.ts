import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  activeMeeting,
  day,
  calendarDays,
  dailyLog,
  daysBetween,
  decodeCalendarFeeds,
  decodeNotes,
  decodeTasks,
  encodeCalendarFeeds,
  filterNotes,
  indexEventsByDay,
  moon,
  nextRecurrenceDate,
  onDay,
  overdueTasks,
  parseDate,
  parseNoteLines,
  reminders,
  reorder,
  shift,
  sortedTasks,
  taskError,
  toggleChecklistLine,
  updateLog,
  weeklyMinutes,
  withTime,
  type Task,
} from '../src/core/agenda';
import {
  answerChunk,
  cachedRates,
  calculate,
  conversion,
  convert,
  convertUnit,
  decodeCalcHistory,
  decodeHistory,
  decodePresets,
  defaultPresets,
  encodeCalcHistory,
  encodeHistory,
  isLiveExpression,
  openaiChunk,
  openaiQuestion,
  question,
  readRates,
  splitCodeBlocks,
  translated,
  UndoBuffer,
  type ChatTurn,
} from '../src/core/assistant';
import {
  filterHistory,
  filterHistoryResult,
  imageMime,
  isImageToken,
  plainTextMime,
  remember,
  selectFiles,
  sortHistory,
  textLimit,
  validText,
} from '../src/core/files';
import {parseCalendar} from '../src/core/ical';
import {lyricIndex, lyricKaraoke, parseLyrics} from '../src/core/lyrics';
import {allPages, available, hubSections, pageFor, pages, widgetPair} from '../src/core/pages';
import {cities, methodFor, schedule, validZone, worldClock, zoneTime} from '../src/core/prayer';
import {albumTint, charcoal, drawerBudget, fallbackTint, paint, trayHeight} from '../src/core/surface';
import {Pomodoro} from '../src/core/timer';
import {installedVersion, newerVersion} from '../src/core/releases';
import {extendedForecast, forecast, formatTemp} from '../src/core/weather';

const date = '2026-12-16';
test('only newer stable private release tags produce an update', () => {
  assert.equal(newerVersion('v' + installedVersion), null);
  assert.equal(newerVersion('v2.10.0\n', '2.9.9'), '2.10.0');
  assert.equal(newerVersion('v1.13.4', '2.0.0'), null);
  assert.equal(newerVersion('v2.0.1', '2.0.0'), '2.0.1');
  for (const tag of ['v3.0', 'v3.2.1-rc1', '<b>v3.0.0</b>']) assert.throws(() => newerVersion(tag));
});
const task: Task = {id: '1', title: 'Review', date, start: '09:05', end: '11:00', color: 1, done: false};

test('dates cross year, leap day and daylight saving boundaries without losing a day', () => {
  assert.equal(parseDate('2026-02-29'), undefined);
  assert.equal(day(parseDate('2024-02-29')!), '2024-02-29');
  assert.equal(day(shift(parseDate('2026-12-31')!, 1)), '2027-01-01');
  assert.equal(daysBetween(new Date(2026, 2, 7, 23), new Date(2026, 2, 9, 1)), 2);
  assert.equal(withTime(date, '24:00'), undefined);
  assert.equal(withTime(date, '1:10'), undefined);
  assert.equal(withTime(date, '00:00'), +new Date(2026, 11, 16));
  assert.equal(calendarDays(new Date(2021, 1, 28), true).length, 28);
  assert.equal(calendarDays(new Date(2026, 11, 16), true).length, 35);
  const month = calendarDays(new Date(2026, 10, 1), true);
  assert.equal(month.length, 42);
  assert.equal(month[0].getDay(), 1);
  assert.equal(day(month[0]), '2026-10-26');
  assert.equal(day(month[41]), '2026-12-06');
  const week = calendarDays(new Date(2026, 10, 1), false);
  assert.equal(day(week[6]), '2026-11-01');
});

test('bad settings and malformed tasks do not suppress valid tasks', () => {
  assert.equal(taskError(task), '');
  for (const change of [{title: ' '}, {date: '2026-03-32'}, {start: ''}, {end: '09:04'}, {start: 'abc'}]) {
    assert.ok(taskError({...task, ...change}));
  }
  assert.deepEqual(decodeTasks('{'), []);
  assert.deepEqual(
    decodeTasks(JSON.stringify([null, [], task, {...task, color: 400}, {...task, done: 'no'}])),
    [task],
  );
  const later = {...task, id: '2', start: '10:00'};
  const anytime = {...task, id: '3', start: '', end: ''};
  const items = [anytime, later, task];
  assert.deepEqual(sortedTasks(items, date, false), [task, later, anytime]);
  assert.deepEqual(sortedTasks(items, date, true), items);
  assert.deepEqual(reorder(items, 0, 2), [later, task, anytime]);
  assert.deepEqual(reorder(items, 0, -1), items);
  assert.equal(nextRecurrenceDate('2026-12-18', 'weekdays'), '2026-12-21');
  assert.equal(nextRecurrenceDate('2026-01-31', 'monthly'), '2026-02-28');
  assert.equal(nextRecurrenceDate('2026-12-16', 'daily'), '2026-12-17');
  assert.equal(nextRecurrenceDate('2026-12-16', 'weekly'), '2026-12-23');
  assert.equal(nextRecurrenceDate('2026-12-16', 'none'), undefined);
  const late = overdueTasks(
    [
      {...task, id: 'old', date: '2026-12-14', done: false},
      {...task, id: 'old-done', date: '2026-12-14', done: true},
      {...task, id: 'today', date: '2026-12-16', done: false},
    ],
    '2026-12-16',
  );
  assert.deepEqual(
    late.map((t) => t.id),
    ['old'],
  );
});

test('snooze preserves future end alarm, skips obsolete alarms, and respects completion', () => {
  const alarms = reminders(task);
  assert.deepEqual(
    alarms.map((a) => a.time),
    [withTime(date, '09:05'), withTime(date, '11:00')],
  );
  const snooze = withTime(date, '09:15')!;
  assert.deepEqual(
    reminders({...task, snooze}).map((a) => a.time),
    [snooze, alarms[1].time],
  );
  assert.equal(reminders({...task, snooze: withTime(date, '11:15')}).length, 1);
  assert.deepEqual(reminders({...task, snooze, done: true}), []);
  assert.deepEqual(reminders({...task, start: '', end: ''}), []);
});

test('daily progress survives serialization, is nonnegative, and retained for 180 days', () => {
  const d = parseDate(date)!;
  let log = dailyLog('invalid');
  log = updateLog(log, d, 250, 0);
  log = updateLog(log, d, 250, 25);
  log = dailyLog(JSON.stringify(log));
  assert.deepEqual(log[date], {water: 500, minutes: 25, sessions: 1});
  assert.equal(updateLog(log, d, -800, 0)[date].water, 0);
  for (let i = 1; i <= 180; i++) log = updateLog(log, shift(d, i), 0, 1);
  assert.equal(Object.keys(log).length, 180);
  assert.equal(log[date], undefined);
  assert.deepEqual(dailyLog(JSON.stringify({[date]: {water: -1, minutes: 0, sessions: 0}})), {});
  const weekLog = updateLog(updateLog(updateLog({}, d, 0, 25), shift(d, -6), 0, 30), shift(d, -7), 0, 99);
  assert.equal(weeklyMinutes(weekLog, d), 55);
  assert.deepEqual(decodeNotes('bad-json'), []);
  const notes = decodeNotes(
    JSON.stringify([
      {id: '1', text: 'First', updated: 100, title: 'Welcome', pinned: true},
      {id: '', text: 'Bad', updated: 100},
      {id: '2', text: 'x'.repeat(3001), updated: 100},
      ...Array.from({length: 60}, (_, i) => ({id: 'n' + i, text: 'note ' + i, updated: i})),
    ]),
  );
  assert.equal(notes.length, 50);
  assert.equal(notes[0].id, '1');
  const found = filterNotes(
    [
      {id: 'a', text: 'buy milk', updated: 10},
      {id: 'b', text: 'weekly sync', title: 'Work', updated: 20, pinned: true},
      {id: 'c', text: 'work notes', updated: 30},
    ],
    'work',
  );
  assert.deepEqual(
    found.map((f) => f.note.id),
    ['b', 'c'],
  );
  const md = '# Goals\n- [ ] Ship release\n- [x] Run tests\n- Item';
  const parsedLines = parseNoteLines(md);
  assert.equal(parsedLines[0].kind, 'heading');
  assert.equal(parsedLines[1].kind, 'check');
  assert.equal(parsedLines[1].checked, false);
  assert.equal(parsedLines[2].checked, true);
  assert.equal(parsedLines[3].kind, 'bullet');
  assert.equal(toggleChecklistLine(md, 1).split('\n')[1], '- [x] Ship release');
  assert.equal(toggleChecklistLine(md, 2).split('\n')[2], '- [ ] Run tests');
});

test('focus skips do not earn sessions, full rounds get the long break', () => {
  const cycle = new Pomodoro({focus: 25, short: 5, long: 15, rounds: 2});
  cycle.setFocusMinutes(45);
  assert.equal(cycle.timer.duration, 2700);
  assert.equal(cycle.completed, 0);
  cycle.setFocusMinutes(25);
  cycle.advance(false);
  assert.equal(cycle.completed, 0);
  assert.equal(cycle.timer.duration, 300);
  cycle.advance();
  cycle.advance();
  assert.equal(cycle.progress, 1);
  cycle.advance();
  cycle.advance();
  assert.equal(cycle.phase, 'long');
  assert.equal(cycle.progress, 2);
  assert.equal(cycle.timer.duration, 900);
  cycle.advance();
  assert.equal(cycle.progress, 0);
  assert.equal(cycle.timer.duration, 1500);
});

test('only five stable tabs are navigable and every reminder has a destination', () => {
  assert.deepEqual(
    allPages.map((id) => pages[id].name),
    ['Media', 'Hub', 'Calendar', 'Shelf & OCR', 'Mirai AI'],
  );
  assert.ok(Object.isFrozen(allPages));
  for (const id of hubSections) assert.equal(pageFor(id), 'hub');
  for (const id of allPages) assert.equal(pageFor(id), id);
  assert.equal(
    available('shelf', (id) => id === 'ocr'),
    true,
  );
  assert.equal(
    available('hub', (id) => id === 'water'),
    true,
  );
  assert.equal(
    available('hub', (id) => id === 'media'),
    false,
  );
  assert.equal(
    available('ask', () => false),
    false,
  );
});

test('drawer budget counts GTK in display pixels and reserves the panel', () => {
  for (const scale of [0.85, 1, 1.25, 1.35]) {
    for (const factor of [1, 2]) {
      for (const shelf of [true, false]) {
        for (const height of [420, 900, 1080]) {
          const body = drawerBudget(height * factor, 32 * factor, factor, scale, shelf);
          const total = (body * scale) / factor + (shelf ? trayHeight : 0);
          assert.ok(total <= Math.min(height - 40, 400 * scale) + 0.001);
          assert.ok(body > 100 * factor);
        }
      }
    }
  }
});

test('album tint respects alpha, row padding, neutral fallback and contrast bounds', () => {
  const bytes = Uint8Array.from([240, 0, 0, 0, 0, 0, 0, 0, 0, 40, 255, 255]);
  const blue = albumTint(bytes, 1, 2, 8, 4);
  const red = albumTint(Uint8Array.from([255, 0, 0]), 1, 1, 3, 3);
  assert.ok(blue[2] > red[2] && red[0] > blue[0]);
  assert.deepEqual(albumTint(Uint8Array.from([215, 215, 215]), 1, 1, 3, 3), fallbackTint);
  assert.deepEqual(albumTint(bytes, 1, 1, 4, 4), fallbackTint);
  assert.equal(paint(blue, true).top, paint(red, true).top);
  assert.notEqual(paint(blue, true).bottom, paint(red, true).bottom);
  for (const tint of [blue, red, fallbackTint]) {
    tint.forEach((value, i) => assert.ok(value >= charcoal[i] && value <= charcoal[i] + 23));
  }
});

test('secondary text keeps 4.5:1 contrast on glass over a white desktop', () => {
  const luminance = (rgb: number[]) => {
    const [r, g, b] = rgb.map((value) => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const css = readFileSync('stylesheet.css', 'utf8');
  const muted = css.match(/\.mirai-muted,[^{]+\{\s*color:\s*#([a-f0-9]{6})/i);
  assert.ok(muted);
  const text = luminance(muted[1].match(/../g)!.map((pair) => parseInt(pair, 16)));
  // Use the per-channel ceiling even though no single cover reaches all three
  // maxima at once. Composite a 9% white card over both ends of the gradient.
  const [r, g, b] = charcoal;
  for (const frosted of [true, false]) {
    for (const rgba of Object.values(paint([r + 23, g + 23, b + 23], frosted, frosted ? 'glass' : 'classic'))) {
      const channels = rgba.slice(5, -1).split(',').map(Number);
      const alpha = channels.pop()!;
      const card = channels.map((value) => (value * alpha + 255 * (1 - alpha)) * 0.91 + 255 * 0.09);
      const contrast = (text + 0.05) / (luminance(card) + 0.05);
      assert.ok(contrast >= 4.5, 'Insufficient contrast ' + contrast + ' on ' + rgba);
    }
  }
  const lightMuted = css.match(/\.mirai-notch\.mirai-light \.mirai-muted,[^{]+\{\s*color:\s*#([a-f0-9]{6})/i);
  assert.ok(lightMuted);
  const lightInk = luminance(lightMuted[1].match(/../g)!.map((pair) => parseInt(pair, 16)));
  for (const style of ['sky-glass', 'sky-solid'] as const) {
    for (const rgba of Object.values(paint(fallbackTint, style === 'sky-glass', style))) {
      const channels = rgba.slice(5, -1).split(',').map(Number);
      const alpha = channels.pop()!;
      for (const backdrop of [0, 255]) {
        const bg = channels.map((value) => value * alpha + backdrop * (1 - alpha));
        const contrast = (luminance(bg) + 0.05) / (lightInk + 0.05);
        assert.ok(contrast >= 4.5, 'Insufficient light contrast ' + contrast + ' on ' + style + ' ' + rgba);
      }
    }
  }
  const deepMuted = css.match(/\.mirai-sky-deep \.mirai-muted,[^{]+\{\s*color:\s*#([a-f0-9]{6})/i);
  assert.ok(deepMuted);
  const deepText = luminance(deepMuted[1].match(/../g)!.map((pair) => parseInt(pair, 16)));
  for (const rgba of Object.values(paint(fallbackTint, false, 'sky-deep'))) {
    const channels = rgba.slice(5, -1).split(',').map(Number);
    const alpha = channels.pop()!;
    const bg = channels.map((value) => value * alpha + 255 * (1 - alpha));
    const contrast = (deepText + 0.05) / (luminance(bg) + 0.05);
    assert.ok(contrast >= 4.5, 'Insufficient sky-deep contrast ' + contrast + ' on ' + rgba);
  }
  const deepErr = css.match(/\.mirai-sky-deep \.mirai-error \{\s*color:\s*#([a-f0-9]{6})/i);
  assert.ok(deepErr);
  const deepErrLum = luminance(deepErr[1].match(/../g)!.map((pair) => parseInt(pair, 16)));
  for (const rgba of Object.values(paint(fallbackTint, false, 'sky-deep'))) {
    const channels = rgba.slice(5, -1).split(',').map(Number);
    const alpha = channels.pop()!;
    const bg = channels.map((value) => value * alpha + 255 * (1 - alpha));
    const contrast = (deepErrLum + 0.05) / (luminance(bg) + 0.05);
    assert.ok(contrast >= 4.5, 'Insufficient sky-deep error contrast ' + contrast + ' on ' + rgba);
  }
  assert.equal(paint(fallbackTint, false, 'black').top, 'rgba(0, 0, 0, 1)');
});

test('widget pairs are deterministic after settings migrations', () => {
  assert.deepEqual(widgetPair('water', 'water'), ['water', 'tasks']);
  assert.deepEqual(widgetPair('invalid', 'invalid'), ['tasks', 'water']);
  assert.deepEqual(widgetPair('moon', 'world'), ['moon', 'world']);
});

test('local math follows operator precedence and rejects invalid text and non-finite arithmetic', () => {
  assert.equal(calculate('24 × 1000 ='), 24000);
  assert.equal(calculate('-2^2 + 4 * (10 + 20) ÷ 3 ='), 36);
  assert.equal(calculate('2^3^2'), 512);
  assert.equal(calculate('5x20% ='), 1);
  assert.equal(calculate('−3.5 + .5 ='), -3);
  assert.equal(calculate('2^-3='), 0.125);
  assert.equal(calculate('sqrt(144) ='), 12);
  assert.equal(calculate('15% of 240 ='), 36);
  assert.equal(calculate('25% dari 800'), 200);
  assert.equal(calculate('ans + 5', 37), 42);
  assert.equal(calculate('ans * 2'), undefined);
  assert.deepEqual(splitCodeBlocks('Before\n```ts\nconst x = 1;\n```\nAfter'), [
    {code: false, text: 'Before'},
    {code: true, lang: 'ts', text: 'const x = 1;'},
    {code: false, text: 'After'},
  ]);
  assert.equal(isLiveExpression('12 * 8'), true);
  assert.equal(isLiveExpression('ans + 5', 37), true);
  assert.equal(isLiveExpression('ans + 5'), false);
  assert.equal(isLiveExpression('10 km to mi'), true);
  assert.equal(isLiveExpression('hello world'), false);
  const calcHist = decodeCalcHistory(
    encodeCalcHistory([{expr: '2 + 2', answer: '4', time: 1000}]),
  );
  assert.deepEqual(calcHist, [{expr: '2 + 2', answer: '4', time: 1000}]);
  for (const input of [
    '=',
    '1/0=',
    'sqrt(-4)=',
    'foo(2)=',
    '1+(2=',
    '2(2)=',
    '0xFF=',
    '1..8=',
    '3^9999999=',
    '('.repeat(300),
  ])
    assert.equal(calculate(input), undefined, input);
});

test('offline unit converter handles length, mass, volume, temperature, data and time', () => {
  const miles = convertUnit('10 km to mi');
  assert.ok(miles && miles.unit === 'mi' && Math.abs(miles.value - 6.21371) < 0.001);
  assert.deepEqual(convertUnit('100 C to F'), {value: 212, unit: '°F'});
  assert.deepEqual(convertUnit('32 f ke c'), {value: 0, unit: '°C'});
  assert.deepEqual(convertUnit('2.5 kg in g'), {value: 2500, unit: 'g'});
  assert.deepEqual(convertUnit('1 gb to mb'), {value: 1024, unit: 'MB'});
  assert.deepEqual(convertUnit('2 hours to min'), {value: 120, unit: 'min'});
  assert.equal(convertUnit('10 km to kg'), undefined);
  assert.equal(convertUnit('hello to world'), undefined);
});

test('exchange conversion handles lowercase, decimals, fallback providers and unsupported symbols', () => {
  const input = conversion('12,50 USD ke idr =')!;
  assert.deepEqual(input, {amount: 12.5, from: 'USD', to: 'IDR'});
  const data = readRates({base_code: 'USD', rates: {IDR: 16000, EUR: 0.8, bad: 45, GBP: -10}}, 'test', 123)!;
  assert.equal(convert(input, data), 200000);
  assert.equal(convert(conversion('1eur in idr')!, data), 20000);
  assert.equal(convert(conversion('1 USD to gbp')!, data), undefined);
  assert.equal(
    convert(conversion('1usd to idr')!, readRates({base: 'USD', rates: {IDR: 15000}}, 'other')!),
    15000,
  );
  assert.equal(conversion('example USD to EUR'), undefined);
  assert.equal(readRates({rates: []}, 'test'), undefined);
});

test('assistant keeps five prior exchanges, translates only current text and omits thought parts', () => {
  const turns = Array.from(
    {length: 14},
    (_, i): ChatTurn => ({role: i % 2 ? 'model' : 'user', parts: [{text: String(i)}]}),
  );
  const chat = question('Apa kabar?', turns, null, new Date());
  assert.equal(chat.contents.length, 11);
  assert.equal(chat.contents[0].parts[0].text, '4');
  const request = question('Morning', turns, 'Indonesian', new Date());
  assert.equal(request.contents.length, 1);
  assert.match(request.systemInstruction.parts[0].text, /Indonesian/);
  const event = {
    candidates: [{content: {parts: [{thought: true, text: 'skip'}, {text: 'Selamat '}, {text: 'pagi'}]}}],
  };
  assert.equal(answerChunk(event), 'Selamat pagi');
  assert.equal(answerChunk({}), '');
  assert.deepEqual(translated('Language: English\nSelamat pagi\nBandung'), {
    language: 'English',
    result: 'Selamat pagi\nBandung',
  });
  const buffer = new UndoBuffer();
  for (const v of ['a', 'ab', 'abc']) buffer.push(v);
  assert.equal(buffer.step(-1), 'ab');
  assert.equal(buffer.step(1), 'abc');
  buffer.step(-1);
  buffer.push('different');
  assert.equal(buffer.step(1), 'different');
});

test('only relevant, dated currency quotes reach a chat request', () => {
  const raw = JSON.stringify({
    values: {IDR: 16000, GBP: 0.8, EUR: -1},
    source: 'Frankfurter',
    time: 1577836800000,
  });
  const rates = cachedRates(raw);
  assert.ok(rates);
  assert.equal(cachedRates('broken'), undefined);
  assert.equal(cachedRates(raw, 123), undefined);
  assert.equal(cachedRates(raw.replace('Frankfurter', 'unknown')), undefined);
  const instruction = (prompt: string, target: string | null = null) =>
    question(prompt, [], target, new Date(), rates).systemInstruction.parts[0].text;
  assert.match(instruction('Berapa harga dalam idr?'), /2020-01-01.*1 USD = 16000 IDR/);
  assert.doesNotMatch(instruction('Berapa harga dalam IDR?'), /GBP|EUR/);
  assert.doesNotMatch(instruction('How is the weather?'), /Frankfurter/);
  assert.doesNotMatch(instruction('How much in IDR?', 'Japanese'), /Frankfurter/);
});

test('shelf handles range and toggle selections without changing order or original references', () => {
  const files = ['a', 'b', 'c', 'd'];
  let selected = selectFiles(files, new Set(), 'c', '', false);
  selected = selectFiles(files, selected, 'a', 'c', true);
  assert.deepEqual(
    files.filter((item) => selected.has(item)),
    ['a', 'b', 'c'],
  );
  assert.deepEqual([...selectFiles(files, selected, 'c', 'a', false)], ['a', 'b']);
  assert.equal(selected.size, 3);
  assert.deepEqual(files, ['a', 'b', 'c', 'd']);
});

test('history rejects sensitive markers, huge UTF-8 data, URI lists, whitespace and duplicate entries', () => {
  assert.equal(plainTextMime(['text/plain', 'text/plain;charset=utf-8']), 'text/plain;charset=utf-8');
  assert.equal(plainTextMime(['UTF8_STRING']), 'UTF8_STRING');
  for (const marker of [
    'x-kde-passwordManagerHint',
    'application/x-keepass',
    'text/uri-list',
    'application/x-gnome-copied-files',
  ])
    assert.equal(plainTextMime([marker, 'text/plain']), undefined);
  assert.equal(validText('💚'.repeat(textLimit / 4 + 1)), false);
  assert.equal(validText('  \n'), false);
  assert.equal(validText('a\0b'), false);
  assert.deepEqual(remember(['two', 'one'], 'one', 2), ['one', 'two']);
  assert.deepEqual(remember(['two', 'one'], 'three', 2), ['three', 'two']);
  assert.deepEqual(sortHistory(['a', 'b', 'c'], ['c', 'missing']), ['c', 'a', 'b']);
  assert.deepEqual(filterHistory(['Hello World', 'API_KEY=123', 'Meeting notes'], 'api_key'), ['API_KEY=123']);
  assert.deepEqual(filterHistory(['Hello World', 'API_KEY=123', 'Meeting notes'], '/\\d{3}$/'), ['API_KEY=123']);
  assert.deepEqual(filterHistory(['[broken', 'normal'], '/[unclosed/'), []);
  assert.deepEqual(filterHistoryResult(['Hello [broken', 'normal'], '/[broken/'), {
    items: ['Hello [broken'],
    invalidRegex: true,
  });
});

test('synced lyric parser recognizes multiple tags, fractional and empty lines, and reverse seeks', () => {
  const lines = parseLyrics(
    '[ar:Band]\n[00:02.30][00:06.70]First\n[00:01.02]Intro\r\n[00:09:24]\n[00:62]Invalid',
  );
  assert.deepEqual(
    lines.map((l) => l.at),
    [1.02, 2.3, 6.7, 9.24],
  );
  assert.equal(lyricIndex(lines, 0), -1);
  assert.equal(lines[lyricIndex(lines, 8)].text, 'First');
  const enhanced = parseLyrics('[00:10.00] <00:10.00>I <00:10.50>got <00:11.00>new <00:11.50>rules');
  assert.equal(enhanced[0].text, 'I got new rules');
  assert.equal(enhanced[0].words?.length, 4);
  assert.deepEqual(lyricKaraoke(enhanced, 0, 10.6), {spoken: 'I got', upcoming: 'new rules'});
  assert.deepEqual(lyricKaraoke(enhanced, 0, 12.0), {spoken: 'I got new rules', upcoming: ''});
  const plain = parseLyrics('[00:10.00] Hello quiet world tonight\n[00:14.00] Next');
  const start = lyricKaraoke(plain, 0, 10.1);
  const mid = lyricKaraoke(plain, 0, 12.0);
  const end = lyricKaraoke(plain, 0, 13.8);
  assert.ok(start.spoken.length > 0 && start.upcoming.length > 0);
  assert.ok(mid.spoken.length >= start.spoken.length);
  assert.equal(end.spoken, 'Hello quiet world tonight');
  assert.equal(end.upcoming, '');
  assert.equal(lyricIndex(lines, 1.02), 0);
  assert.equal(lyricIndex([], 7), -1);
  // Quadratic DoS guard: many repeated line tags + >64 word tags stay fast and bounded.
  const lineTags = Array.from({length: 30}, (_, i) => `[00:${String(i).padStart(2, '0')}.00]`).join('');
  const wordTags = Array.from({length: 120}, (_, i) => `<00:01.${String(i % 60).padStart(2, '0')}>w${i}`).join(' ');
  const t0 = performance.now();
  const stress = parseLyrics(lineTags + wordTags);
  const elapsed = performance.now() - t0;
  assert.equal(stress.length, 16);
  assert.ok((stress[0].words?.length ?? 0) <= 64);
  assert.ok(elapsed < 250, 'parseLyrics too slow: ' + elapsed + 'ms');
  assert.deepEqual(lyricKaraoke(plain, 0, 12.0), mid);
});

test('Jakarta prayer schedule, calculations, local date boundaries, world time and moon', () => {
  const jakarta = cities[0];
  const now = new Date('2026-12-15T18:00:00Z');
  const times = schedule(now, jakarta, 'auto', false);
  assert.equal(times.method, 'Singapore');
  assert.equal(times.next?.name, 'Fajr');
  assert.equal(times.today.length, 6);
  assert.equal(
    times.times.some((t) => t.name === 'Sunrise'),
    false,
  );
  assert.equal(times.direction, 295);
  assert.equal(zoneTime(now, jakarta.zone), '01:00');
  const local = times.today.map((t) => zoneTime(t.at, jakarta.zone));
  assert.ok(local[0] >= '04:00' && local[0] <= '04:45', local.join(','));
  assert.ok(local[4] >= '17:45' && local[4] <= '18:25', local.join(','));
  assert.ok(+times.today[3].at < +schedule(now, jakarta, 'auto', true).today[3].at);
  const after = schedule(new Date('2026-12-16T15:00:00Z'), jakarta, 'auto', false);
  assert.equal(after.next?.name, 'Fajr');
  assert.ok(+after.next!.at > +after.today[5].at);
  assert.equal(methodFor('Asia/Riyadh'), 'UmmAlQura');
  assert.equal(validZone('Not/AZone'), false);
  assert.match(worldClock(now, 'Europe/London'), /London  18:00/);
  assert.equal(moon(new Date(Date.UTC(2000, 0, 6, 18, 14))).light, 0);
  assert.equal(moon(new Date(Date.UTC(2000, 0, 21, 12))).light, 100);
});

test('weather drops stale and invalid samples and uses local low, high and night icon', () => {
  const now = Date.parse('2026-12-16T11:00:00Z');
  const sample = (h: number, n: number) => ({
    time: new Date(now + h * 3600000).toISOString(),
    data: {
      instant: {details: {air_temperature: n}},
      next_1_hours: {summary: {symbol_code: 'partlycloudy_night'}},
    },
  });
  const report = forecast(
    {
      properties: {
        timeseries: [sample(-2, 200), sample(0, 27.8), sample(2, 25), sample(6, 31.2), sample(24, 38)],
      },
    },
    now,
  );
  assert.deepEqual(report, {
    degrees: 28,
    low: 25,
    high: 31,
    time: now,
    description: 'Partly cloudy',
    icon: 'weather-few-clouds-night-symbolic',
  });
  assert.equal(forecast({}, now), undefined);
  assert.equal(forecast({properties: {timeseries: [sample(0, NaN)]}}, now), undefined);
  assert.equal(formatTemp(20, 'c', 'en-US'), '20°C');
  assert.equal(formatTemp(20, 'f', 'id-ID'), '68°F');
  assert.equal(formatTemp(20, 'auto', 'en-US'), '68°F');
  assert.equal(formatTemp(20, 'auto', 'id-ID'), '20°C');
  const ext = extendedForecast(
    {
      properties: {
        timeseries: [
          sample(0, 20),
          sample(3, 22),
          sample(6, 25),
          sample(9, 24),
          sample(12, 21),
          sample(30, 19),
          sample(54, 23),
        ],
      },
    },
    now,
    'UTC',
  );
  assert.equal(ext.hourly.length, 4);
  assert.ok(ext.daily.length >= 2 && ext.daily.length <= 5);
});
test('activeMeeting prioritizes linked and live meetings within lead window', () => {
  const now = Date.UTC(2026, 11, 20, 10, 0);
  const events = [
    {title: 'All day', start: now - 3600000, end: now + 3600000, allDay: true},
    {title: 'Later', start: now + 60 * 60000, end: now + 90 * 60000, allDay: false, link: 'https://meet.google.com/a'},
    {title: 'No link live', start: now - 5 * 60000, end: now + 25 * 60000, allDay: false},
    {title: 'Standup', start: now + 5 * 60000, end: now + 35 * 60000, allDay: false, link: 'https://meet.google.com/b'},
  ];
  const m = activeMeeting(events, now, 10);
  assert.ok(m);
  assert.equal(m.event.title, 'Standup');
  assert.equal(m.live, false);
  assert.equal(m.minutesLeft, 5);
});
test('fast-forward recurrence handles BYDAY, MONTHLY and YEARLY safely without losing events', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:byday',
    'DTSTART:20200106T090000Z',
    'DTEND:20200106T093000Z',
    'RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR',
    'SUMMARY:Weekday standup',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:monthly',
    'DTSTART:20190115T100000Z',
    'DTEND:20190115T110000Z',
    'RRULE:FREQ=MONTHLY',
    'SUMMARY:Monthly review',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:yearly',
    'DTSTART:20151220T120000Z',
    'DTEND:20151220T130000Z',
    'RRULE:FREQ=YEARLY',
    'SUMMARY:Anniversary',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:leap',
    'DTSTART:20200229T120000Z',
    'DTEND:20200229T130000Z',
    'RRULE:FREQ=YEARLY',
    'SUMMARY:Leap day',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
  const parsed = parseCalendar(ics, Date.UTC(2026, 11, 15), Date.UTC(2027, 0, 15));
  assert.ok(parsed.some((e) => e.title === 'Weekday standup'));
  assert.ok(parsed.some((e) => e.title === 'Monthly review'));
  assert.ok(parsed.some((e) => e.title === 'Anniversary'));
});

test('calendar parses local dates, IANA time zones and recurring exceptions without duplicates', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:planner',
    'DTSTART;TZID=Asia/Jakarta:20261216T090000',
    'DTEND;TZID=Asia/Jakarta:20261216T100000',
    'SUMMARY:Planning',
    'RRULE:FREQ=DAILY;COUNT=4',
    'EXDATE;TZID=Asia/Jakarta:20261217T090000',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:planner',
    'RECURRENCE-ID;TZID=Asia/Jakarta:20261218T090000',
    'DTSTART;TZID=Asia/Jakarta:20261218T100000',
    'DTEND;TZID=Asia/Jakarta:20261218T110000',
    'SUMMARY:Changed',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:planner',
    'RECURRENCE-ID;TZID=Asia/Jakarta:20261219T090000',
    'DTSTART;TZID=Asia/Jakarta:20261219T090000',
    'STATUS:CANCELLED',
    'SUMMARY:Cancelled',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:day',
    'SUMMARY:All day',
    'DTSTART;VALUE=DATE:20261223',
    'DTEND;VALUE=DATE:20261224',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:other',
    'DTSTART:20261224T030000Z',
    'SUMMARY:Cancelled',
    'STATUS:CANCELLED',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
  const events = parseCalendar(ics, Date.UTC(2026, 11, 15), Date.UTC(2027, 0, 1));
  assert.deepEqual(
    events.map((e) => e.title),
    ['Planning', 'Changed', 'All day'],
  );
  assert.equal(events[0].start, Date.UTC(2026, 11, 16, 2));
  assert.equal(events[1].start, Date.UTC(2026, 11, 18, 3));
  assert.equal(events[1].end - events[1].start, 3600000);
  assert.ok(events[2].allDay && onDay(events[2], new Date(2026, 11, 23)));
  assert.equal(onDay(events[2], new Date(2026, 11, 24)), false);
  assert.throws(() => parseCalendar('not an iCal feed', 0, Infinity));
  // Expired multi-year recurrences and noisy recurring invites must not starve later events.
  const noisy = ['BEGIN:VCALENDAR', 'VERSION:2.0'];
  for (let i = 0; i < 30; i++) {
    noisy.push(
      'BEGIN:VEVENT',
      'UID:expired-' + i,
      'DTSTART:20150101T090000Z',
      'DTEND:20150101T100000Z',
      'RRULE:FREQ=DAILY;UNTIL=20240101T000000Z',
      'SUMMARY:Expired ' + i,
      'END:VEVENT',
    );
  }
  noisy.push(
    'BEGIN:VEVENT',
    'UID:flood',
    'DTSTART:20200101T010000Z',
    'DTEND:20200101T013000Z',
    'RRULE:FREQ=DAILY',
    'SUMMARY:Flood',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:real',
    'DTSTART:20261220T090000Z',
    'DTEND:20261220T100000Z',
    'SUMMARY:Important meeting',
    'X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:zoom',
    'DTSTART:20261221T090000Z',
    'DTEND:20261221T100000Z',
    'SUMMARY:Zoom sync',
    'DESCRIPTION:Join at https://us02web.zoom.us/j/1234567890 now',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:unsafe',
    'DTSTART:20261222T090000Z',
    'DTEND:20261222T100000Z',
    'SUMMARY:Untrusted link',
    'URL:https://example.com/meet.google.com/fake',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  );
  const parsed = parseCalendar(noisy.join('\r\n'), Date.UTC(2026, 11, 15), Date.UTC(2027, 11, 15));
  const important = parsed.find((e) => e.title === 'Important meeting');
  assert.ok(important, 'Legitimate event was starved by earlier recurring series');
  assert.equal(important.link, 'https://meet.google.com/abc-defg-hij');
  assert.equal(parsed.find((e) => e.title === 'Zoom sync')?.link, 'https://us02web.zoom.us/j/1234567890');
  assert.equal(parsed.find((e) => e.title === 'Untrusted link')?.link, undefined);
});

test('events ending at midnight stay on the preceding day and zero-length events are visible', () => {
  const start = +new Date(2026, 11, 16, 23, 59);
  const end = +new Date(2026, 11, 17, 0, 0);
  const event = {title: 'Late task', start, end, allDay: false};
  assert.ok(onDay(event, new Date(start)));
  assert.equal(onDay(event, new Date(end)), false);
  assert.ok(onDay({...event, start: end}, new Date(end)));
  const spanEnd = +new Date(2026, 11, 18, 12, 0);
  const idx = indexEventsByDay([event, {title: 'Multi-day', start, end: spanEnd, allDay: false}]);
  assert.equal(idx.get('2026-12-16')?.length, 2);
  assert.equal(idx.get('2026-12-17')?.map((e) => e.title).join(','), 'Multi-day');
  assert.equal(idx.get('2026-12-18')?.map((e) => e.title).join(','), 'Multi-day');
  assert.equal(idx.get('2026-12-19'), undefined);
});

test('multi-feed calendar decoding migrates legacy single URLs and rejects unsafe entries', () => {
  const legacy = decodeCalendarFeeds('https://calendar.google.com/calendar/ical/abc/public/basic.ics');
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].enabled, true);
  assert.equal(legacy[0].color, 0);
  const encoded = encodeCalendarFeeds([
    {id: 'work', name: 'Work', url: 'webcal://cal.example.com/work.ics', color: 2, enabled: true},
    {id: 'bad', name: 'Local', url: 'https://127.0.0.1/private.ics', color: 1, enabled: true},
    {id: 'dup', name: 'Duplicate', url: 'https://cal.example.com/work.ics', color: 3, enabled: false},
  ]);
  const decoded = decodeCalendarFeeds(encoded);
  assert.equal(decoded.length, 1);
  assert.equal(decoded[0].url, 'https://cal.example.com/work.ics');
  assert.equal(decoded[0].color, 2);
});

test('OpenAI-compatible payloads, history persistence, presets, and clipboard image tokens validate cleanly', () => {
  const turns: ChatTurn[] = [
    {role: 'user', parts: [{text: 'Hello'}]},
    {role: 'model', parts: [{text: 'Hi there'}], provider: 'Ollama'},
  ];
  const req = openaiQuestion('Next?', turns, null, 'llama3.2', new Date());
  assert.equal(req.model, 'llama3.2');
  assert.equal(req.stream, true);
  assert.equal(req.messages[1].role, 'user');
  assert.equal(req.messages[2].role, 'assistant');
  assert.equal(openaiChunk({choices: [{delta: {content: 'Tok'}}]}), 'Tok');
  assert.equal(openaiChunk({choices: [{message: {content: 'Full'}}]}), 'Full');
  assert.equal(openaiChunk({}), '');
  assert.deepEqual(decodeHistory(encodeHistory(turns)), turns);
  assert.deepEqual(decodeHistory('not-json'), []);
  assert.equal(decodePresets('bad').length, defaultPresets.length);
  assert.equal(imageMime(['image/png']), 'image/png');
  assert.equal(imageMime(['x-kde-passwordManagerHint', 'image/png']), undefined);
  assert.equal(imageMime(['text/plain']), undefined);
  const tok = 'mirai-img:0123456789abcdef.png';
  assert.equal(isImageToken(tok), true);
  assert.equal(isImageToken('mirai-img:../../etc/passwd'), false);
  const imgResult = filterHistoryResult(
    [tok, 'Meeting notes'],
    'png',
    {[tok]: {token: tok, path: '/x', mime: 'image/png', bytes: 2048, label: 'Image · PNG · 2 KB', created: 1}},
  );
  assert.deepEqual(imgResult.items, [tok]);
});
