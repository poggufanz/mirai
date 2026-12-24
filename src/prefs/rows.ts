import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {parseDate} from '../core/agenda';
import {exportBackup, parseBackup, personalKeys} from '../core/backup';
import {activities, allPages, pages, widgetIds, widgets} from '../core/pages';
import {cities, methods, type Place} from '../core/prayer';
import {aiEndpointUrl, Web} from '../core/web';
import {checkRelease} from '../core/process';
import {installedVersion, releasesUrl} from '../core/releases';
import {control, linkAccount, locationRow} from './services';

function validZone(value: string) {
  if (!value) return true;
  try {
    Intl.DateTimeFormat(undefined, {timeZone: value});
    return true;
  } catch {
    return false;
  }
}

export function populate(window: Adw.PreferencesWindow, settings: Gio.Settings) {
  const unbind: (() => void)[] = [];
  const web = new Web();
  window.set_default_size(710, 720);
  function page(title: string, icon_name: string) {
    const p = new Adw.PreferencesPage({title, icon_name});
    window.add(p);
    return p;
  }
  function group(p: Adw.PreferencesPage, title: string, description = '') {
    const g = new Adw.PreferencesGroup({title, description});
    p.add(g);
    return g;
  }
  function bind(key: string, row: Adw.PreferencesRow, prop: string, group: Adw.PreferencesGroup) {
    row.set_name('mirai-' + key);
    settings.bind(key, row, prop, Gio.SettingsBindFlags.DEFAULT);
    unbind.push(() => Gio.Settings.unbind(row, prop));
    group.add(row);
  }
  function toggle(g: Adw.PreferencesGroup, key: string, title: string, subtitle = '') {
    const row = new Adw.SwitchRow({title, subtitle});
    bind(key, row, 'active', g);
    return row;
  }
  function spin(
    g: Adw.PreferencesGroup,
    key: string,
    title: string,
    lower: number,
    upper: number,
    step = 1,
    subtitle = '',
  ) {
    const row = new Adw.SpinRow({
      title,
      subtitle,
      digits: step < 1 ? 2 : 0,
      adjustment: new Gtk.Adjustment({lower, upper, step_increment: step, page_increment: step * 4}),
    });
    bind(key, row, 'value', g);
    return row;
  }
  function couple(masterKey: string, rows: Gtk.Widget[]) {
    const sync = () => {
      const enabled = settings.get_boolean(masterKey);
      for (const item of rows) item.sensitive = enabled;
    };
    sync();
    const id = settings.connect('changed', (_s, changed) => {
      if (changed === masterKey) sync();
    });
    unbind.push(() => settings.disconnect(id));
  }
  function text(g: Adw.PreferencesGroup, key: string, title: string) {
    bind(key, new Adw.EntryRow({title}), 'text', g);
  }
  function validatedText(
    g: Adw.PreferencesGroup,
    key: string,
    title: string,
    validate: (value: string) => string | null,
  ) {
    const row = new Adw.EntryRow({
      title,
      text: settings.get_string(key),
      show_apply_button: true,
    });
    row.set_name('mirai-' + key);
    const id = settings.connect('changed', (_s, changed) => {
      if (changed !== key) return;
      const next = settings.get_string(key);
      if (row.text !== next) row.text = next;
    });
    unbind.push(() => settings.disconnect(id));
    row.connect('apply', () => {
      const value = row.text.trim();
      const problem = validate(value);
      if (problem) {
        row.title = title + ' · ' + problem;
        return;
      }
      row.title = title;
      settings.set_string(key, value);
    });
    g.add(row);
    return row;
  }
  function select(
    g: Adw.PreferencesGroup,
    key: string,
    title: string,
    values: readonly string[],
    labels: string[] = [...values],
  ) {
    const row = new Adw.ComboRow({title, model: Gtk.StringList.new(labels)});
    row.set_name('mirai-' + key);
    const sync = () => (row.selected = Math.max(0, values.indexOf(settings.get_string(key))));
    sync();
    const id = settings.connect('changed', (_s, changed) => {
      if (changed === key) sync();
    });
    unbind.push(() => settings.disconnect(id));
    row.connect('notify::selected', () => {
      const value = values[row.selected];
      if (value) settings.set_string(key, value);
    });
    g.add(row);
    return row;
  }
  const main = page('Notch', 'preferences-desktop-appearance-symbolic');
  const appearance = group(main, 'Appearance', 'The collapsed notch always fits inside the top bar.');
  select(
    appearance,
    'appearance',
    'Style',
    ['sky-solid', 'sky-glass', 'sky-deep', 'black', 'glass', 'classic', 'floating'],
    ['Sky Solid', 'Sky Glass', 'Sky Deep', 'Pitch Black', 'Glass', 'Classic', 'Floating'],
  );
  select(
    appearance,
    'status-ring',
    'Left indicator',
    ['off', 'water', 'battery'],
    ['Shortcuts and playback', 'Water goal', 'Battery level'],
  );
  toggle(
    appearance,
    'show-clock',
    'Date and time',
    'Use the GNOME clock format. Turning this off keeps a calendar button.',
  );
  spin(appearance, 'notch-width', 'Minimum width', 80, 420, 4, 'Automatically fits the clock and shortcuts');
  spin(appearance, 'notch-scale', 'Scale', 0.85, 1.35, 0.05, 'Keeps the native clock at its original size');
  spin(appearance, 'corner-radius', 'Corner radius', 0, 16);
  spin(appearance, 'animation-speed', 'Animation speed', 0.5, 2, 0.1);
  const behavior = group(main, 'Behavior');
  toggle(behavior, 'hover-expand', 'Open on hover');
  const hoverDelay = spin(behavior, 'hover-delay', 'Hover delay (ms)', 100, 1500, 20);
  couple('hover-expand', [hoverDelay]);
  toggle(behavior, 'hide-fullscreen', 'Hide in fullscreen', 'Hide when the Mirai display is fullscreen');
  select(
    behavior,
    'monitor-mode',
    'Display',
    ['primary', 'active'],
    ['Primary monitor', 'Follow active monitor'],
  );
  toggle(
    behavior,
    'privacy-hide-capture',
    'Hide during screenshots and recordings',
    'Automatically hide the notch during GNOME screenshots or screen recordings',
  );
  toggle(
    behavior,
    'privacy-hide-share',
    'Hide during screen sharing',
    'Automatically hide the notch while sharing your screen',
  );
  toggle(
    behavior,
    'privacy-mode',
    'Privacy mode',
    'Keep the notch hidden until you turn this off or press the shortcut',
  );
  const capture = page('Capture', 'camera-photo-symbolic');
  const captureGroup = group(capture, 'Native capture', 'Screenshot and screen recording tools inside the Mirai drawer.');
  toggle(captureGroup, 'enable-capture', 'Screenshot and screen recording', 'Use GNOME Shell capture and annotate screenshots with text, pen strokes and arrows.');
  const setupRow = new Adw.ActionRow({
    title: 'Setup guide',
    subtitle: 'Show the guided 3-step setup banner inside the Hub again',
  });
  setupRow.add_suffix(
    control('Show in Hub', () => {
      settings.set_boolean('onboarding-complete', false);
      setupRow.subtitle = 'Open the Hub tab to run the setup guide.';
    }),
  );
  behavior.add(setupRow);
  toggle(
    behavior,
    'battery-saver',
    'Battery saver',
    'Reduce animations and disable background blur while discharging',
  );
  const backup = group(
    main,
    'Backup and reset',
    'Export or import Mirai settings as JSON. Keyring credentials are never included.',
  );
  const includePersonalRow = new Adw.ActionRow({
    title: 'Include personal data',
    subtitle: 'Include tasks, daily log, and quick notes in exports',
  });
  const includePersonalSwitch = new Gtk.Switch({valign: Gtk.Align.CENTER});
  includePersonalRow.add_suffix(includePersonalSwitch);
  includePersonalRow.activatable_widget = includePersonalSwitch;
  backup.add(includePersonalRow);
  const includeRoutingRow = new Adw.ActionRow({
    title: 'Include AI provider and endpoint',
    subtitle: 'Include provider, model, and custom endpoint URL in exports',
  });
  const includeRoutingSwitch = new Gtk.Switch({valign: Gtk.Align.CENTER});
  includeRoutingRow.add_suffix(includeRoutingSwitch);
  includeRoutingRow.activatable_widget = includeRoutingSwitch;
  backup.add(includeRoutingRow);
  const backupRow = new Adw.ActionRow({
    title: 'Backup file',
    subtitle: 'Save or restore a Mirai backup JSON file',
  });
  const exportBtn = control('Export', () => {
    const dialog = new Gtk.FileDialog({title: 'Export Mirai settings', initial_name: 'mirai-backup.json'});
    dialog.save(window, null, (_d, res) => {
      let file: Gio.File;
      try {
        file = dialog.save_finish(res);
      } catch {
        return;
      }
      const schema = settings.settings_schema;
      const entries: Record<string, unknown> = {};
      for (const key of schema.list_keys()) {
        entries[key] = settings.get_value(key).recursiveUnpack();
      }
      const json = exportBackup(entries, includePersonalSwitch.active, includeRoutingSwitch.active);
      file.replace_contents_bytes_async(
        new GLib.Bytes(new TextEncoder().encode(json)),
        null,
        false,
        Gio.FileCreateFlags.REPLACE_DESTINATION | Gio.FileCreateFlags.PRIVATE,
        null,
        (f, writeRes) => {
          try {
            f!.replace_contents_finish(writeRes);
            const path = file.get_path();
            if (path) {
              try {
                GLib.chmod(path, 0o600);
              } catch {
                /* ignore chmod error */
              }
            }
            backupRow.subtitle = 'Exported to ' + (file.get_basename() ?? 'backup file');
          } catch {
            backupRow.subtitle = 'Could not write backup file.';
          }
        },
      );
    });
  });
  const importBtn = control('Import', () => {
    const dialog = new Gtk.FileDialog({title: 'Import Mirai settings'});
    dialog.open(window, null, (_d, res) => {
      let file: Gio.File;
      try {
        file = dialog.open_finish(res);
      } catch {
        return;
      }
      file.load_contents_async(null, (f, loadRes) => {
        try {
          const [ok, raw] = f!.load_contents_finish(loadRes);
          if (!ok || !raw) throw new Error();
          const parsed = parseBackup(new TextDecoder().decode(raw));
          if ('error' in parsed) {
            backupRow.subtitle = parsed.error;
            return;
          }
          const prefCount = Object.keys(parsed.settings).length;
          const personalCount = Object.keys(parsed.personal).length;
          const routingCount = Object.keys(parsed.routing).length;
          const applyEntries = (entries: Record<string, unknown>, extraSkipped = 0) => {
            const schema = settings.settings_schema;
            const validKeys = new Set(schema.list_keys());
            let applied = 0;
            let skipped = extraSkipped;
            for (const [key, val] of Object.entries(entries)) {
              if (!validKeys.has(key)) {
                skipped++;
                continue;
              }
              const sig = schema.get_key(key).get_value_type().dup_string();
              try {
                const variant = new GLib.Variant(sig, val);
                settings.set_value(key, variant);
                applied++;
              } catch {
                skipped++;
              }
            }
            backupRow.subtitle =
              'Imported ' +
              applied +
              (applied === 1 ? ' setting' : ' settings') +
              (skipped ? ' (' + skipped + ' skipped)' : '');
          };
          const details = [prefCount + ' preference' + (prefCount === 1 ? '' : 's')];
          if (personalCount) details.push(personalCount + ' personal data field' + (personalCount === 1 ? '' : 's'));
          if (routingCount) details.push(routingCount + ' AI routing field' + (routingCount === 1 ? '' : 's'));
          const confirm = new Adw.AlertDialog({
            heading: 'Import Mirai backup?',
            body:
              'This file contains ' +
              details.join(', ') +
              '. ' +
              (routingCount
                ? 'AI provider and endpoint changes can redirect prompts to another server. '
                : '') +
              (personalCount ? 'Importing personal data replaces your current tasks, logs, and notes.' : ''),
          });
          confirm.add_response('cancel', 'Cancel');
          confirm.add_response('prefs', 'Preferences only');
          if (personalCount || routingCount) {
            confirm.add_response('all', 'Import all');
            confirm.set_response_appearance('all', Adw.ResponseAppearance.DESTRUCTIVE);
          }
          confirm.connect('response', (_d, id) => {
            if (id === 'prefs') applyEntries(parsed.settings, personalCount + routingCount);
            else if (id === 'all') applyEntries({...parsed.settings, ...parsed.personal, ...parsed.routing});
          });
          confirm.present(window);
        } catch {
          backupRow.subtitle = 'Could not read backup file.';
        }
      });
    });
  });
  backupRow.add_suffix(exportBtn);
  backupRow.add_suffix(importBtn);
  backup.add(backupRow);
  const resetRow = new Adw.ActionRow({
    title: 'Reset to defaults',
    subtitle: 'Restore preferences while optionally keeping your tasks, logs, and notes',
  });
  const resetBtn = control('Reset', () => {
    const dialog = new Adw.AlertDialog({
      heading: 'Reset Mirai settings?',
      body: 'Choose whether to keep your tasks, daily logs, and quick notes, or erase everything. Keyring credentials remain untouched.',
    });
    dialog.add_response('cancel', 'Cancel');
    dialog.add_response('prefs', 'Preferences only');
    dialog.add_response('all', 'Reset everything');
    dialog.set_response_appearance('all', Adw.ResponseAppearance.DESTRUCTIVE);
    dialog.connect('response', (_d, id) => {
      if (id !== 'prefs' && id !== 'all') return;
      for (const key of settings.settings_schema.list_keys()) {
        if (key === 'debug-state' || key === 'credential-revision') continue;
        if (id === 'prefs' && personalKeys.has(key)) continue;
        settings.reset(key);
      }
      resetRow.subtitle =
        id === 'prefs'
          ? 'Preferences restored (personal data kept).'
          : 'All settings and personal data restored to defaults.';
    });
    dialog.present(window);
  });
  resetRow.add_suffix(resetBtn);
  backup.add(resetRow);
  const hud = group(main, 'System indicators', 'Critical notifications stay in GNOME.');
  toggle(hud, 'enable-hud', 'Show live system updates');
  const hudRows: Gtk.Widget[] = [];
  for (const [id, label] of [
    ['volume', 'Volume'],
    ['brightness', 'Brightness'],
    ['keyboard-backlight', 'Keyboard backlight'],
    ['microphone', 'Microphone mute'],
    ['battery', 'Power and charging'],
    ['bluetooth', 'Bluetooth connections'],
    ['keyboard', 'Caps Lock and input language'],
    ['banners', 'Simple notification banners'],
  ])
    hudRows.push(toggle(hud, 'notify-' + id, label));
  const interactiveBanners = toggle(
    hud,
    'notify-interactive',
    'Interactive notification actions',
    'Show up to two action buttons inside the notch for non-critical notifications',
  );
  hudRows.push(interactiveBanners);
  hudRows.push(spin(hud, 'hud-duration', 'Indicator duration (ms)', 600, 8000, 100));
  const mutedApps = new Adw.EntryRow({title: 'Ignore apps (comma-separated)'});
  bind('muted-apps', mutedApps, 'text', hud);
  hudRows.push(mutedApps);
  couple('enable-hud', hudRows);
  const syncBannerChildren = () => {
    const on = settings.get_boolean('enable-hud') && settings.get_boolean('notify-banners');
    interactiveBanners.sensitive = on;
    mutedApps.sensitive = on;
  };
  syncBannerChildren();
  const bannerCoupleId = settings.connect('changed', (_s, changed) => {
    if (changed === 'enable-hud' || changed === 'notify-banners') syncBannerChildren();
  });
  unbind.push(() => settings.disconnect(bannerCoupleId));
  const releases = group(
    main,
    'Mirai ' + installedVersion,
    'Checks GitHub releases for newer versions. Downloads and installation remain manual.',
  );
  toggle(
    releases,
    'update-alerts',
    'Notify me about updates',
    'Check when Mirai starts and once a day after that.',
  );
  const release = new Adw.ActionRow({title: 'GitHub releases'});
  const check = control('Check', () => {
    release.subtitle = 'Checking…';
    check.sensitive = false;
    void web.run(
      'release',
      (cancel) => checkRelease(cancel, (url, c) => web.get(url, c, {maxBytes: 256 * 1024})),
      (version) => {
        release.subtitle = version ? 'Mirai ' + version + ' is available' : 'Mirai is up to date';
        check.sensitive = true;
      },
      () => {
        release.subtitle = 'Could not reach GitHub releases. Check your connection and try again.';
        check.sensitive = true;
      },
    );
  });
  release.add_suffix(check);
  release.add_suffix(new Gtk.LinkButton({uri: releasesUrl, label: 'Releases', valign: Gtk.Align.CENTER}));
  releases.add(release);

  const navigation = page('Activities', 'view-grid-symbolic');
  const tabs = group(
    navigation,
    'Navigation',
    'Hover over an icon to see its name. Scroll on the clock or use the arrow keys to switch tabs. Focus, Water, Prayer, Widgets and Today share the Hub.',
  );
  select(
    tabs,
    'hover-page',
    'Open on hover',
    allPages,
    allPages.map((id) => pages[id].name),
  );
  const modules = group(
    navigation,
    'Activities',
    'Switch off an activity to stop its background work. Turning off File shelf immediately clears staged shelf items for privacy. Tab positions stay fixed.',
  );
  for (const {module, name} of Object.values(activities)) toggle(modules, 'enable-' + module, name);
  const media = group(navigation, 'Media and shelf');
  const mediaArt = select(
    media,
    'media-art',
    'Media artwork',
    ['album', 'planet', 'sky', 'space', 'aurora', 'sunset', 'sakura'],
    ['Album artwork', 'Planet', 'Sky', 'Outer space', 'Aurora', 'Sunset', 'Sakura'],
  );
  const appVolume = toggle(
    media,
    'media-app-volume',
    'Prefer per-app media volume',
    'Control the active player volume instead of system output when available',
  );
  const visualizer = toggle(
    media,
    'enable-visualizer',
    'Audio-reactive visualizer',
    'React to desktop audio output using PipeWire and GStreamer.',
  );
  const lyricsToggle = toggle(
    media,
    'enable-lyrics',
    'Synced lyrics',
    'Send the song title, artist and duration to LRCLIB for matching.',
  );
  const compactLyrics = toggle(media, 'compact-lyrics', 'Show the current line in the top bar');
  const compactLyricsMode = select(
    media,
    'compact-lyrics-mode',
    'Top bar lyric display',
    ['scroll', 'expand'],
    ['Scroll right to left', 'Expand notch to fit'],
  );
  const splitLyrics = toggle(
    media,
    'split-lyrics',
    'Side-by-side lyrics player',
    'Place playback controls on the left and larger synced lyrics on the right.',
  );
  const autoRemove = toggle(
    media,
    'shelf-auto-remove',
    'Auto-remove after drag',
    'Remove staged shelf files or text after dragging them to another app',
  );
  const clipboardToggle = toggle(
    media,
    'enable-clipboard',
    'Clipboard history',
    'Saves copied text and images locally so history and pins survive restarts. Turning this off stops capture and immediately clears stored items for privacy.',
  );
  const clipboardPaste = toggle(
    media,
    'clipboard-paste',
    'Auto-paste selected history',
    'Press Ctrl+V automatically after selecting a clipboard item with Enter',
  );
  const clipboardIgnored = new Adw.EntryRow({title: 'Excluded apps (comma-separated)'});
  bind('clipboard-ignored-apps', clipboardIgnored, 'text', media);
  const historySize = spin(media, 'history-size', 'Recent items', 5, 100, 5);
  couple('enable-media', [mediaArt, appVolume, visualizer, lyricsToggle]);
  couple('enable-lyrics', [compactLyrics, splitLyrics]);
  const syncCompactLyricsMode = () => {
    compactLyricsMode.sensitive =
      settings.get_boolean('enable-lyrics') && settings.get_boolean('compact-lyrics');
  };
  syncCompactLyricsMode();
  const compactLyricsModeId = settings.connect('changed', (_s, changed) => {
    if (changed === 'enable-lyrics' || changed === 'compact-lyrics') syncCompactLyricsMode();
  });
  unbind.push(() => settings.disconnect(compactLyricsModeId));
  couple('enable-shelf', [autoRemove, clipboardToggle, historySize]);
  const syncClipboardChildren = () => {
    const on = settings.get_boolean('enable-shelf') && settings.get_boolean('enable-clipboard');
    clipboardPaste.sensitive = on;
    clipboardIgnored.sensitive = on;
    historySize.sensitive = on;
  };
  syncClipboardChildren();
  const clipboardPasteId = settings.connect('changed', (_s, changed) => {
    if (changed === 'enable-shelf' || changed === 'enable-clipboard') syncClipboardChildren();
  });
  unbind.push(() => settings.disconnect(clipboardPasteId));

  const daily = page('Daily', 'alarm-symbolic');
  const focus = group(daily, 'Pomodoro', 'Changing a duration or round length resets the current round.');
  const focusGoalText = new Adw.EntryRow({title: 'Current session goal (optional)'});
  bind('focus-goal-text', focusGoalText, 'text', focus);
  couple('enable-timer', [
    spin(focus, 'focus-minutes', 'Focus (min)', 1, 120),
    spin(focus, 'break-minutes', 'Short break (min)', 1, 60),
    spin(focus, 'long-break-minutes', 'Long break (min)', 1, 90),
    spin(focus, 'round-length', 'Sessions per round', 1, 12),
    spin(focus, 'focus-goal', 'Daily session goal', 1, 24),
    focusGoalText,
    toggle(focus, 'auto-start-break', 'Start breaks automatically'),
    toggle(focus, 'auto-start-focus', 'Start the next focus session automatically'),
    toggle(
      focus,
      'focus-dnd',
      'Do Not Disturb while focusing',
      'Silence GNOME notification banners during active Focus sessions',
    ),
    toggle(
      focus,
      'focus-sound',
      'Phase completion sound',
      'Play a subtle system chime when a Focus or break session ends',
    ),
  ]);
  const water = group(daily, 'Water');
  const waterGoal = spin(water, 'water-goal', 'Daily goal (ml)', 250, 6000, 50);
  const glassSize = spin(water, 'glass-size', 'One drink (ml)', 50, 1000, 50);
  const waterRemind = toggle(water, 'water-reminders', 'Water reminders');
  const waterInterval = spin(water, 'water-interval', 'Reminder interval (min)', 10, 240, 5);
  couple('enable-water', [waterGoal, glassSize, waterRemind]);
  const syncWaterInterval = () => {
    waterInterval.sensitive = settings.get_boolean('enable-water') && settings.get_boolean('water-reminders');
  };
  syncWaterInterval();
  const waterIntervalId = settings.connect('changed', (_s, changed) => {
    if (changed === 'enable-water' || changed === 'water-reminders') syncWaterInterval();
  });
  unbind.push(() => settings.disconnect(waterIntervalId));
  const calendar = group(daily, 'Tasks');
  const taskReminders = toggle(calendar, 'task-reminders', 'Remind me at the start and end of tasks');
  const manualOrder = toggle(calendar, 'manual-order', 'Manual task order');
  const enableIcal = toggle(
    calendar,
    'enable-calendar',
    'Read iCal calendars',
    'Add one or more HTTPS or webcal iCal feeds under Services.',
  );
  const enableNativeCal = toggle(
    calendar,
    'enable-native-calendar',
    'GNOME Online Accounts calendars',
    'Read local and synced calendars from GNOME Calendar and Evolution Data Server.',
  );
  const hideAllDay = toggle(
    calendar,
    'hide-all-day',
    'Hide all-day events',
    'Show only timed meetings and events in Tasks and Today',
  );
  const meetingChip = toggle(
    calendar,
    'enable-meeting-chip',
    'Active meeting chip',
    'Show upcoming meeting countdown and join button in the collapsed notch',
  );
  const calLead = spin(calendar, 'calendar-lead', 'Before events (min)', 0, 120, 5);
  couple('enable-tasks', [taskReminders, manualOrder, enableIcal, enableNativeCal]);
  const syncCalChildren = () => {
    const on =
      settings.get_boolean('enable-tasks') &&
      (settings.get_boolean('enable-calendar') || settings.get_boolean('enable-native-calendar'));
    hideAllDay.sensitive = on;
    meetingChip.sensitive = on;
    calLead.sensitive = on;
  };
  syncCalChildren();
  const calChildId = settings.connect('changed', (_s, changed) => {
    if (['enable-tasks', 'enable-calendar', 'enable-native-calendar'].includes(changed)) syncCalChildren();
  });
  unbind.push(() => settings.disconnect(calChildId));
  const pair = group(
    daily,
    'Widgets',
    'Select two different widgets. Tasks, Weather, Battery, World clocks, Moon, and Countdown avoid duplicating the top Hub cards.',
  );
  const widgetControls: Gtk.Widget[] = [];
  const choose = (key: string, other: string, title: string) => {
    const selector = select(
      pair,
      key,
      title,
      widgetIds,
      widgetIds.map((id) => widgets[id]),
    );
    widgetControls.push(selector);
    let previous = settings.get_string(key);
    selector.connect('notify::selected', () => {
      const current = widgetIds[selector.selected];
      const old = previous;
      previous = current;
      if (settings.get_string(other) === current && current !== old) settings.set_string(other, old);
    });
  };
  choose('widget-left', 'widget-right', 'Left card');
  choose('widget-right', 'widget-left', 'Right card');
  widgetControls.push(
    validatedText(pair, 'world-zone-one', 'First time zone', (v) =>
      validZone(v) ? null : 'Invalid IANA time zone',
    ),
    validatedText(pair, 'world-zone-two', 'Second time zone', (v) =>
      validZone(v) ? null : 'Invalid IANA time zone',
    ),
  );
  const countdownName = new Adw.EntryRow({title: 'Countdown name'});
  bind('countdown-name', countdownName, 'text', pair);
  widgetControls.push(
    countdownName,
    validatedText(pair, 'countdown-date', 'Date (YYYY-MM-DD, blank for New Year)', (v) =>
      !v || parseDate(v) ? null : 'Use YYYY-MM-DD',
    ),
  );
  couple('enable-widgets', widgetControls);

  const place = page('Location', 'find-location-symbolic');
  const city = group(
    place,
    'Prayer and weather location',
    'Choose a city or set coordinates and the IANA time zone for any location. Prayer times are calculated locally.',
  );
  const preset = new Adw.ComboRow({
    title: 'City presets',
    model: Gtk.StringList.new(['Custom', ...cities.map((c) => c.name)]),
  });
  preset.selected = cities.findIndex((c) => c.name === settings.get_string('city')) + 1;
  const apply = (p: Place) => {
    settings.set_string('city', p.name);
    settings.set_double('latitude', p.lat);
    settings.set_double('longitude', p.lon);
    settings.set_string('city-zone', p.zone);
  };
  preset.connect('notify::selected', () => {
    const p = cities[preset.selected - 1];
    if (p) apply(p);
  });
  city.add(preset);
  city.add(
    locationRow(web, (p) => {
      preset.selected = 0;
      apply(p);
    }),
  );
  text(city, 'city', 'Location name');
  spin(city, 'latitude', 'Latitude', -89.9, 89.9, 0.01);
  spin(city, 'longitude', 'Longitude', -180, 180, 0.01);
  validatedText(city, 'city-zone', 'Time zone', (v) =>
    validZone(v) ? null : 'Invalid IANA time zone',
  );
  const times = group(
    place,
    'Prayer times',
    'Automatic selection uses the city’s time zone. Check times against your local mosque.',
  );
  const prayerMethod = select(
    times,
    'prayer-method',
    'Calculation method',
    methods,
    methods.map((name) => (name === 'auto' ? 'Automatic' : name.replace(/([a-z])([A-Z])/g, '$1 $2'))),
  );
  const hanafi = toggle(times, 'hanafi', 'Hanafi Asr');
  const prayerRemind = toggle(times, 'prayer-reminders', 'Prayer reminders');
  const prayerLead = spin(times, 'prayer-lead', 'Advance reminder (min)', 0, 60);
  const prayerPause = toggle(times, 'prayer-pause', 'Pause music at prayer time');
  couple('enable-prayer', [prayerMethod, hanafi, prayerRemind, prayerPause]);
  const syncPrayerLead = () => {
    prayerLead.sensitive = settings.get_boolean('enable-prayer') && settings.get_boolean('prayer-reminders');
  };
  syncPrayerLead();
  const prayerLeadId = settings.connect('changed', (_s, changed) => {
    if (changed === 'enable-prayer' || changed === 'prayer-reminders') syncPrayerLead();
  });
  unbind.push(() => settings.disconnect(prayerLeadId));
  const weather = group(place, 'Weather');
  toggle(
    weather,
    'enable-weather',
    'MET Norway forecast',
    'Sends rounded coordinates when a weather widget is in use. Data from MET Norway, CC BY 4.0.',
  );
  const weatherUnit = select(
    weather,
    'weather-unit',
    'Temperature unit',
    ['auto', 'c', 'f'],
    ['Automatic', 'Celsius (°C)', 'Fahrenheit (°F)'],
  );
  couple('enable-weather', [weatherUnit]);

  const services = page('Services', 'network-server-symbolic');
  const shortcuts = group(
    services,
    'Shortcuts',
    'Click Set to record a key combination. Press Backspace to clear or Escape to cancel.',
  );
  const shortcutItems: readonly [string, string, readonly string[], boolean][] = [
    ['mirai-toggle', 'Toggle drawer', [], false],
    ['mirai-ask', 'Ask Mirai', ['enable-ask'], false],
    ['mirai-ocr', 'Smart OCR', ['enable-ocr'], false],
    ['mirai-clipboard', 'Clipboard history', ['enable-shelf', 'enable-clipboard'], false],
    ['mirai-shelf', 'File shelf', ['enable-shelf'], false],
    ['mirai-media', 'Media controls', ['enable-media'], false],
    [
      'mirai-hub',
      'Hub',
      ['enable-timer', 'enable-water', 'enable-prayer', 'enable-widgets', 'enable-today'],
      true,
    ],
    ['mirai-calendar', 'Calendar and tasks', ['enable-tasks'], false],
    ['mirai-focus', 'Focus timer', ['enable-timer'], false],
    ['mirai-notes', 'Quick notes', ['enable-today'], false],
    ['mirai-privacy', 'Privacy mode', [], false],
  ];
  for (const [key, name, deps, anyMode] of shortcutItems) {
    const row = new Adw.ActionRow({title: name});
    const cap = new Gtk.ShortcutLabel({
      accelerator: settings.get_strv(key)[0] ?? '',
      disabled_text: 'Not set',
      valign: Gtk.Align.CENTER,
    });
    const clearBtn = control(
      'Clear shortcut',
      () => {
        settings.set_strv(key, []);
        cap.accelerator = '';
        clearBtn.sensitive = false;
      },
      'edit-clear-symbolic',
    );
    clearBtn.sensitive = !!cap.accelerator;
    const setBtn = control('Set', () => {
      const dialog = new Gtk.Window({
        title: name + ' shortcut',
        transient_for: window,
        modal: true,
        resizable: false,
        default_width: 360,
      });
      const prompt = new Gtk.Label({
        label: 'Press a key combination…\nBackspace clears · Escape cancels',
        justify: Gtk.Justification.CENTER,
        wrap: true,
        margin_top: 24,
        margin_bottom: 24,
        margin_start: 20,
        margin_end: 20,
      });
      dialog.set_child(prompt);
      const keys = new Gtk.EventControllerKey();
      keys.connect('key-pressed', (_c, keyval, _code, state) => {
        const mods = state & Gtk.accelerator_get_default_mod_mask();
        if (keyval === Gdk.KEY_Escape && !mods) {
          dialog.close();
          return true;
        }
        if (keyval === Gdk.KEY_BackSpace && !mods) {
          settings.set_strv(key, []);
          cap.accelerator = '';
          clearBtn.sensitive = false;
          dialog.close();
          return true;
        }
        if (!mods || !Gtk.accelerator_valid(keyval, mods)) {
          prompt.label = 'Include Ctrl, Alt, or Super with a key.\nBackspace clears · Escape cancels';
          return true;
        }
        const accel = Gtk.accelerator_name(keyval, mods);
        const conflict = shortcutItems.find(
          ([otherKey]) => otherKey !== key && settings.get_strv(otherKey)[0] === accel,
        );
        if (conflict) {
          prompt.label = 'Already assigned to ' + conflict[1] + '.\nChoose another combination.';
          return true;
        }
        settings.set_strv(key, [accel]);
        cap.accelerator = accel;
        clearBtn.sensitive = true;
        dialog.close();
        return true;
      });
      dialog.add_controller(keys);
      dialog.present();
    });
    row.add_suffix(cap);
    row.add_suffix(setBtn);
    row.add_suffix(clearBtn);
    if (deps.length) {
      const syncDep = () => {
        row.sensitive = anyMode
          ? deps.some((dep) => settings.get_boolean(dep))
          : deps.every((dep) => settings.get_boolean(dep));
      };
      syncDep();
      const depId = settings.connect('changed', (_s, changed) => {
        if (deps.includes(changed)) syncDep();
      });
      unbind.push(() => settings.disconnect(depId));
    }
    shortcuts.add(row);
  }
  toggle(
    shortcuts,
    'enable-ocr',
    'Offline text recognition',
    'Copies text from a selected region using Tesseract. The default shortcut leaves Ubuntu Terminal available.',
  );
  const ocrLang = validatedText(shortcuts, 'ocr-language', 'Installed Tesseract languages (e.g. eng+ind)', (v) =>
    /^[a-zA-Z0-9_]+(?:\+[a-zA-Z0-9_]+){0,5}$/.test(v) ? null : 'Use language codes like eng+ind',
  );
  couple('enable-ocr', [ocrLang]);
  const providerRow = new Adw.ComboRow({
    title: 'Service',
    model: Gtk.StringList.new([
      'Google AI Studio (Gemini)',
      'Vertex AI Express (Gemini)',
      'Local Ollama (OpenAI-compatible)',
      'Cloud OpenAI-compatible',
    ]),
  });
  const providerValues = ['studio', 'vertex', 'ollama', 'openai'] as const;
  providerRow.set_name('mirai-gemini-provider');
  const syncProvider = () =>
    (providerRow.selected = Math.max(0, providerValues.indexOf(settings.get_string('gemini-provider') as (typeof providerValues)[number])));
  syncProvider();
  const providerWatchId = settings.connect('changed', (_s, changed) => {
    if (changed === 'gemini-provider') syncProvider();
  });
  unbind.push(() => settings.disconnect(providerWatchId));
  providerRow.connect('notify::selected', () => {
    const value = providerValues[providerRow.selected];
    if (value) settings.set_string('gemini-provider', value);
  });
  const ai = linkAccount('gemini', settings, web, [providerRow]);
  const geminiModel = validatedText(ai, 'gemini-model', 'Gemini model', (v) =>
    /^gemini-[a-zA-Z0-9._-]{1,100}$/.test(v) ? null : 'Invalid Gemini model name',
  );
  const aiEndpoint = validatedText(ai, 'ai-endpoint', 'API endpoint URL', (v) => {
    const provider = settings.get_string('gemini-provider');
    if (provider !== 'ollama' && provider !== 'openai') return null;
    try {
      aiEndpointUrl(provider, v);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : 'Invalid endpoint';
    }
  });
  const aiModel = validatedText(ai, 'ai-model', 'Model ID (blank for default)', (v) =>
    !v || /^[a-zA-Z0-9._:/-]{1,120}$/.test(v) ? null : 'Invalid model ID',
  );
  const syncAiFields = () => {
    const provider = settings.get_string('gemini-provider');
    const isGemini = provider === 'studio' || provider === 'vertex';
    geminiModel.visible = isGemini;
    aiEndpoint.visible = !isGemini;
    aiModel.visible = !isGemini;
    if (provider === 'ollama')
      aiEndpoint.title = 'API endpoint URL (default http://127.0.0.1:11434/v1/chat/completions)';
    else if (provider === 'openai')
      aiEndpoint.title = 'API endpoint URL (e.g. https://api.openai.com/v1/chat/completions)';
    else aiEndpoint.title = 'API endpoint URL';
  };
  syncAiFields();
  const aiProviderId = settings.connect('changed::gemini-provider', syncAiFields);
  unbind.push(() => settings.disconnect(aiProviderId));
  const translateTo = new Adw.EntryRow({title: 'Translate into'});
  bind('translate-to', translateTo, 'text', ai);
  couple('enable-ask', [ai]);
  services.add(ai);
  services.add(linkAccount('calendar', settings, web));
  window.connect('close-request', () => {
    web.destroy();
    for (const release of unbind.splice(0)) release();
    return false;
  });
}
