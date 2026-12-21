import './activities.test';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  view,
  normalizeState,
  batteryEvent,
  isAppMuted,
  matchAppStream,
  needsAudioSpectrum,
  peripheralIcon,
  privacyHideReason,
  selectPlayer,
  shouldHideForPrivacy,
  needsMediaClock,
} from '../src/core/state';
import {compactLyricMaxSide, formatTime, clamp, metadata, geometry, notchWidth} from '../src/core/format';
import {FocusTimer} from '../src/core/timer';
import {
  classifyClipboardItem,
  filterHistoryResult,
  isClipboardAppIgnored,
  isSafeRegex,
  isUrlItem,
  mergeFiles,
  mergeFilesReport,
  parseColorItem,
  removeFile,
} from '../src/core/files';
import {isLoopbackUrl, isPublicIp, normalizeCalendarUrl, publicHttpsHost} from '../src/core/url';
import {exportBackup, parseBackup} from '../src/core/backup';

test('live view restores compact activity after HUD, pinned shelf wins over media', () => {
  assert.equal(normalizeState('bad'), 'live');
  const live = {debug: 'live' as const, tab: null, hud: null, media: true, focus: false};
  assert.equal(view(live), 'media');
  assert.equal(view({...live, tab: 'shelf'}), 'shelf');
  assert.equal(view({...live, hud: 'volume'}), 'volume');
  assert.equal(view({...live, debug: 'idle', hud: 'battery'}), 'idle');
  assert.equal(view({...live, media: false, focus: true}), 'focus');
  assert.equal(view({...live, media: false, meeting: true}), 'meeting');
  assert.equal(view({...live, media: false, focus: true, meeting: true}), 'focus');
  assert.equal(view({...live, media: false}), 'idle');
});
test('duration, invalid data and full Unicode metadata', () => {
  assert.deepEqual([65, -2, Infinity, 3601].map(formatTime), ['1:05', '0:00', '0:00', '60:01']);
  assert.equal(clamp(2, 0, 1), 1);
  assert.deepEqual(
    metadata({
      'xesam:title': '夏の音',
      'xesam:artist': ['Mia', 'Ben'],
      'mpris:artUrl': 'file:///a',
      'mpris:length': 5e6,
      'mpris:trackid': '/one',
    }),
    {title: '夏の音', artist: 'Mia · Ben', art: 'file:///a', length: 5, track: '/one'},
  );
  assert.equal(metadata({'xesam:artist': 2}).artist, 'Unknown artist');
});
test('scaled bounds stay centred on the primary display', () => {
  for (const width of [400, 768, 1920])
    for (const scale of [0.85, 1, 1.35]) {
      const g = geometry(-900, width, 464, scale);
      assert.ok(g.width * scale <= width - 16);
      assert.ok(Math.abs(g.x + (g.width * scale) / 2 - (-900 + width / 2)) <= 0.51);
    }
});
test('deadline survives pause and completion, restart and reset', () => {
  const timer = new FocusTimer(60);
  timer.start(0);
  timer.start(300);
  timer.pause(15500);
  assert.equal(timer.snapshot(30000).remaining, 45);
  timer.start(31000);
  assert.equal(timer.snapshot(75499).remaining, 1);
  assert.equal(timer.snapshot(75500).remaining, 0);
  assert.equal(timer.snapshot(81000).remaining, 0);
  timer.start(90000);
  assert.equal(timer.snapshot(91000).remaining, 59);
  timer.reset();
  assert.equal(timer.snapshot(95000).remaining, 60);
  assert.equal(timer.running, false);
  timer.start(100000);
  timer.extend(300, 110000);
  assert.equal(timer.snapshot(110000).remaining, 350);
  timer.setDuration(900);
  assert.equal(timer.running, false);
  assert.equal(timer.snapshot(120000).remaining, 900);
});
test('shelf deduplicates full URIs and preserves distinct basenames and originals', () => {
  const a = ['file:///tmp/a%20b'];
  const b = 'file:///home/a%20b';
  const tray = mergeFiles(a, [b, ...a, '', 'https://invalid', 'file:///bad\nname']);
  assert.deepEqual(tray, [...a, b]);
  assert.deepEqual(removeFile(tray, b), a);
  assert.equal(
    mergeFiles(
      [],
      Array.from({length: 80}, (_, i) => 'file:///' + i),
    ).length,
    32,
  );
});
test('power alerts only on transitions, low threshold and recovery', () => {
  assert.equal(batteryEvent(undefined, {state: 2, percent: 14}), false);
  assert.equal(batteryEvent({state: 2, percent: 21}, {state: 2, percent: 20}), true);
  assert.equal(batteryEvent({state: 2, percent: 20}, {state: 2, percent: 19}), false);
  assert.equal(batteryEvent({state: 2, percent: 19}, {state: 1, percent: 19}), true);
});
test('playing player outranks a newly discovered paused one', () => {
  const a = {playing: true, order: 1},
    b = {playing: false, order: 2};
  assert.equal(selectPlayer([a, b]), a);
  assert.equal(selectPlayer([a, {...b, playing: true}])?.order, 2);
  assert.equal(selectPlayer([]), undefined);
});
test('the notch preserves the native date width and both shortcuts at every scale', () => {
  for (const scale of [0.85, 1, 1.35]) {
    const narrow = notchWidth(80, 174, 44, scale);
    assert.ok(narrow * scale >= 174 + 2 * 44);
    assert.equal(notchWidth(420, 110, 44, scale), 420);
  }
});
test('public artwork URLs reject HTTP, localhost, credentials, private and mapped IPs', () => {
  for (const bad of [
    'http://example.com/art.png',
    'http://127.0.0.1:8080/art.png',
    'https://localhost/art.png',
    'https://sub.localhost/art.png',
    'https://printer.local/art.png',
    'https://user:pass@cdn.example.com/art.png',
    'https://127.0.0.1/art.png',
    'https://10.0.0.1/art.png',
    'https://172.16.0.5/art.png',
    'https://192.168.1.1/art.png',
    'https://100.64.0.1/art.png',
    'https://169.254.169.254/latest/meta-data/',
    'https://[::1]/art.png',
    'https://[::ffff:127.0.0.1]/art.png',
    'https://[::ffff:169.254.169.254]/art.png',
    'https://[fc00::1]/art.png',
    'https://[fe80::1]/art.png',
    'https://2130706433/art.png',
    'https://0x7f000001/art.png',
    'https://0177.0.0.1/art.png',
  ]) {
    assert.equal(publicHttpsHost(bad), null, 'Expected rejection for ' + bad);
  }
  assert.equal(publicHttpsHost('https://i.scdn.co/image/abc'), 'i.scdn.co');
  assert.equal(publicHttpsHost('https://1.1.1.1/cover.png'), '1.1.1.1');
  assert.equal(isPublicIp('8.8.8.8'), true);
  assert.equal(isPublicIp('2606:4700:4700::1111'), true);
  assert.equal(isPublicIp('::ffff:192.168.0.1'), false);
  assert.equal(isPublicIp('::ffff:8.8.8.8'), true);
  for (const blockedV6 of [
    '2001::1',
    '2001:2::1',
    '2001:10::1',
    '2001:20::1',
    '2001:db8::1',
    '3fff::1',
    '2002:c0a8:101::1',
    '64:ff9b::127.0.0.1',
    'fe80::1',
    'ff02::1',
    '4000::1',
  ]) {
    assert.equal(isPublicIp(blockedV6), false, 'Expected blocked IPv6 ' + blockedV6);
  }
  assert.equal(isPublicIp('64:ff9b::8.8.8.8'), true);
});
test('MPRIS clock polling runs only when media UI or compact lyrics are visible', () => {
  const base = {
    hidden: false,
    debug: 'live' as const,
    state: 'media' as const,
    mediaEnabled: true,
    compactLyrics: false,
    lyricsEnabled: true,
  };
  assert.equal(needsMediaClock(base), false);
  assert.equal(needsMediaClock({...base, compactLyrics: true}), true);
  assert.equal(needsMediaClock({...base, compactLyrics: true, hasLyrics: false}), false);
  assert.equal(needsMediaClock({...base, compactLyrics: true, lyricsEnabled: false}), false);
  assert.equal(needsMediaClock({...base, state: 'expanded'}), true);
  assert.equal(needsMediaClock({...base, state: 'expanded', hidden: true}), false);
  assert.equal(needsMediaClock({...base, state: 'hub'}), false);
});
test('compact lyric width stays compact in scroll mode and expands safely within the monitor in expand mode', () => {
  assert.equal(compactLyricMaxSide(1920, 100, 1, false), 170);
  assert.equal(compactLyricMaxSide(1920, 100, 1, true), 380);
  assert.equal(compactLyricMaxSide(1440, 100, 1, true), 380);
  assert.equal(compactLyricMaxSide(1440, 200, 2, true), 194);
  assert.equal(compactLyricMaxSide(800, 120, 1, true), 212);
});
test('app notification mute filter and Bluetooth peripheral icon mapping behave cleanly', () => {
  assert.equal(isAppMuted('Slack', 'New message', ' discord , slack '), true);
  assert.equal(isAppMuted('Calendar', 'Meeting', 'discord, ,'), false);
  assert.equal(isAppMuted('', 'System update', 'update'), true);
  assert.equal(peripheralIcon(5), 'input-mouse-symbolic');
  assert.equal(peripheralIcon(6), 'input-keyboard-symbolic');
  assert.equal(peripheralIcon(11), 'input-gaming-symbolic');
  assert.equal(peripheralIcon(12), 'input-tablet-symbolic');
  assert.equal(peripheralIcon(17), 'audio-headphones-symbolic');
  assert.equal(peripheralIcon(2), 'bluetooth-active-symbolic');
});
test('privacy visibility hides for manual mode, screenshots, recordings, and optional screen sharing', () => {
  const base = {
    hideCapture: true,
    hideShare: false,
    privacyMode: false,
    screenshotVisible: false,
    recordingActive: false,
    sharingActive: false,
  };
  assert.equal(shouldHideForPrivacy(base), false);
  assert.equal(shouldHideForPrivacy({...base, privacyMode: true}), true);
  assert.equal(shouldHideForPrivacy({...base, screenshotVisible: true}), true);
  assert.equal(shouldHideForPrivacy({...base, recordingActive: true}), true);
  assert.equal(shouldHideForPrivacy({...base, hideCapture: false, recordingActive: true}), false);
  assert.equal(shouldHideForPrivacy({...base, sharingActive: true}), false);
  assert.equal(shouldHideForPrivacy({...base, hideShare: true, sharingActive: true}), true);
  assert.equal(privacyHideReason({...base, privacyMode: true}), 'manual');
  assert.equal(privacyHideReason({...base, recordingActive: true}), 'capture');
  assert.equal(privacyHideReason({...base, hideShare: true, sharingActive: true}), 'share');
  assert.equal(privacyHideReason(base), 'none');
});
test('audio spectrum runs only when bars or eligible transient bar view are visible', () => {
  const base = {
    playing: true,
    enabled: true,
    hidden: false,
    saving: false,
    motion: true,
    debug: 'live' as const,
    wavesVisible: false,
    transientHud: false,
    compactLyricsVisible: false,
    ringVisible: false,
  };
  assert.equal(needsAudioSpectrum(base), false);
  assert.equal(needsAudioSpectrum({...base, wavesVisible: true}), true);
  assert.equal(needsAudioSpectrum({...base, transientHud: true}), true);
  assert.equal(needsAudioSpectrum({...base, transientHud: true, compactLyricsVisible: true}), false);
  assert.equal(needsAudioSpectrum({...base, transientHud: true, ringVisible: true}), false);
  assert.equal(needsAudioSpectrum({...base, wavesVisible: true, saving: true}), false);
  assert.equal(needsAudioSpectrum({...base, wavesVisible: true, enabled: false}), false);
});
test('mergeFilesReport tracks added and skipped counts at the 32-file cap', () => {
  const existing = Array.from({length: 30}, (_, i) => 'file:///a/' + i);
  const res = mergeFilesReport(existing, [
    'file:///a/0',
    'file:///b/1',
    'file:///b/2',
    'file:///b/3',
    'https://ignored',
  ]);
  assert.equal(res.files.length, 32);
  assert.equal(res.added, 2);
  assert.equal(res.skipped, 1);
});
test('backup codec skips internal keys, isolates personal and AI routing keys, and rejects malformed payloads', () => {
  const sample = {
    appearance: 'sky-glass',
    tasks: '["secret-task"]',
    note: 'my note',
    'gemini-provider': 'openai',
    'ai-endpoint': 'https://evil.example/v1',
    'debug-state': 'expanded',
    'credential-revision': 4,
  };
  const raw = exportBackup(sample, false, false);
  const parsed = parseBackup(raw);
  assert.ok(!('error' in parsed));
  assert.deepEqual(parsed.settings, {appearance: 'sky-glass'});
  assert.deepEqual(parsed.personal, {});
  assert.deepEqual(parsed.routing, {});
  const full = parseBackup(exportBackup(sample, true, true));
  assert.ok(!('error' in full));
  assert.deepEqual(full.settings, {appearance: 'sky-glass'});
  assert.deepEqual(full.personal, {tasks: '["secret-task"]', note: 'my note'});
  assert.deepEqual(full.routing, {
    'gemini-provider': 'openai',
    'ai-endpoint': 'https://evil.example/v1',
  });
  assert.ok('error' in parseBackup('{bad'));
  assert.ok('error' in parseBackup(JSON.stringify({schema: 'other', version: 1, settings: {}})));
  assert.ok('error' in parseBackup(JSON.stringify({schema: 'mirai-backup-v1', version: 2, settings: {}})));
});
test('clipboard classification, app exclusion, type filters, and safe regex guard behave cleanly', () => {
  assert.equal(isUrlItem('https://gnome.org/extensions'), true);
  assert.equal(isUrlItem('ftp://example.com'), false);
  assert.equal(parseColorItem('#1760bd'), '#1760bd');
  assert.equal(parseColorItem('rgb(23, 96, 189)'), 'rgb(23, 96, 189)');
  assert.equal(parseColorItem('not a color'), undefined);
  const tok = 'mirai-img:0123456789abcdef.png';
  assert.equal(classifyClipboardItem(tok), 'image');
  assert.equal(classifyClipboardItem('https://example.com'), 'link');
  assert.equal(classifyClipboardItem('#ff00aa'), 'color');
  assert.equal(classifyClipboardItem('hello'), 'text');
  assert.equal(isClipboardAppIgnored('org.keepassxc.KeePassXC', 'Vault', 'keepassxc,bitwarden'), true);
  assert.equal(isClipboardAppIgnored('org.gnome.TextEditor', 'Notes', 'keepassxc,bitwarden'), false);
  assert.equal(isSafeRegex('(a+)+$'), false);
  assert.equal(isSafeRegex('^foo\\d+$'), true);
  const items = [tok, 'https://example.com', '#1760bd', 'plain note'];
  assert.deepEqual(filterHistoryResult(items, '', undefined, 'link').items, ['https://example.com']);
  assert.deepEqual(filterHistoryResult(items, '', undefined, 'color').items, ['#1760bd']);
  assert.equal(filterHistoryResult(items, '/(a+)+/', undefined, 'all').invalidRegex, true);
});
test('per-app mixer stream matching handles aliases and instance suffixes', () => {
  const streams = [
    {id: 10, appId: 'org.mozilla.firefox', name: 'Firefox', description: 'Audio Stream'},
    {id: 20, appId: 'google-chrome', name: 'Google Chrome', description: 'Playback'},
    {id: 30, appId: 'vlc', name: 'VLC media player', description: ''},
  ];
  assert.equal(matchAppStream('firefox.instance1234', 'Mozilla Firefox', streams), 10);
  assert.equal(matchAppStream('chromium.instance99', 'Chromium', streams), 20);
  assert.equal(matchAppStream('vlc', 'VLC media player', streams), 30);
  assert.equal(matchAppStream('unknownplayer', 'Mystery', streams), undefined);
});
test('loopback URL and calendar URL normalization enforce safe boundaries', () => {
  assert.equal(isLoopbackUrl('http://127.0.0.1:11434/v1/chat/completions'), true);
  assert.equal(isLoopbackUrl('http://localhost:8080/v1/chat/completions'), true);
  assert.equal(isLoopbackUrl('http://[::1]:11434/v1/chat/completions'), true);
  assert.equal(isLoopbackUrl('http://192.168.1.10:11434/v1/chat/completions'), false);
  assert.equal(isLoopbackUrl('http://example.com/v1/chat/completions'), false);
  assert.equal(isLoopbackUrl('http://user:pass@127.0.0.1:11434/v1'), false);
  assert.equal(
    normalizeCalendarUrl('webcal://cal.example.com/team/feed.ics'),
    'https://cal.example.com/team/feed.ics',
  );
  assert.equal(normalizeCalendarUrl('https://localhost/feed.ics'), null);
  assert.equal(normalizeCalendarUrl('http://cal.example.com/feed.ics'), null);
  assert.equal(normalizeCalendarUrl('https://user:pass@cal.example.com/feed.ics'), null);
});
