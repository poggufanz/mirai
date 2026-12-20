import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {parseDate} from '../core/agenda';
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
    'Fullscreen display',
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
  const hud = group(main, 'System indicators', 'Critical and actionable notifications stay in GNOME.');
  toggle(hud, 'enable-hud', 'Show live system updates');
  const hudRows: Gtk.Widget[] = [];
  for (const [id, label] of [
    ['volume', 'Volume'],
    ['brightness', 'Brightness'],
    ['battery', 'Power and charging'],
    ['keyboard', 'Caps Lock and input language'],
    ['banners', 'Simple notification banners'],
  ])
    hudRows.push(toggle(hud, 'notify-' + id, label));
  hudRows.push(spin(hud, 'hud-duration', 'Indicator duration (ms)', 600, 8000, 100));
  const mutedApps = new Adw.EntryRow({title: 'Ignore apps (comma-separated)'});
  bind('muted-apps', mutedApps, 'text', hud);
  hudRows.push(mutedApps);
  couple('enable-hud', hudRows);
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
    'Switch off an activity to stop its background work. Tab positions stay fixed.',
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
    'Saves copied text and images locally so history and pins survive restarts. Turn off to clear stored data.',
  );
  const clipboardPaste = toggle(
    media,
    'clipboard-paste',
    'Auto-paste selected history',
    'Press Ctrl+V automatically after selecting a clipboard item with Enter',
  );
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
  const syncClipboardPaste = () => {
    clipboardPaste.sensitive =
      settings.get_boolean('enable-shelf') && settings.get_boolean('enable-clipboard');
  };
  syncClipboardPaste();
  const clipboardPasteId = settings.connect('changed', (_s, changed) => {
    if (changed === 'enable-shelf' || changed === 'enable-clipboard') syncClipboardPaste();
  });
  unbind.push(() => settings.disconnect(clipboardPasteId));

  const daily = page('Daily', 'alarm-symbolic');
  const focus = group(daily, 'Pomodoro', 'Changing a duration or round length resets the current round.');
  couple('enable-timer', [
    spin(focus, 'focus-minutes', 'Focus (min)', 1, 120),
    spin(focus, 'break-minutes', 'Short break (min)', 1, 60),
    spin(focus, 'long-break-minutes', 'Long break (min)', 1, 90),
    spin(focus, 'round-length', 'Sessions per round', 1, 12),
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
  couple('enable-water', [
    spin(water, 'water-goal', 'Daily goal (ml)', 250, 6000, 50),
    spin(water, 'glass-size', 'One drink (ml)', 50, 1000, 50),
    toggle(water, 'water-reminders', 'Water reminders'),
    spin(water, 'water-interval', 'Reminder interval (min)', 10, 240, 5),
  ]);
  const calendar = group(daily, 'Tasks');
  couple('enable-tasks', [
    toggle(calendar, 'task-reminders', 'Remind me at the start and end of tasks'),
    toggle(calendar, 'manual-order', 'Manual task order'),
    toggle(calendar, 'hide-all-day', 'Hide all-day events', 'Show only timed meetings and events in Tasks and Today'),
    toggle(calendar, 'enable-calendar', 'Read iCal calendars', 'Add one or more HTTPS or webcal iCal feeds under Services.'),
    spin(calendar, 'calendar-lead', 'Before events (min)', 0, 120, 5),
  ]);
  const pair = group(
    daily,
    'Widgets',
    'Select two different widgets. World clocks use IANA time zone names.',
  );
  const choose = (key: string, other: string, title: string) => {
    const selector = select(
      pair,
      key,
      title,
      widgetIds,
      widgetIds.map((id) => widgets[id]),
    );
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
  validatedText(pair, 'world-zone-one', 'First time zone', (v) =>
    validZone(v) ? null : 'Invalid IANA time zone',
  );
  validatedText(pair, 'world-zone-two', 'Second time zone', (v) =>
    validZone(v) ? null : 'Invalid IANA time zone',
  );
  text(pair, 'countdown-name', 'Countdown name');
  validatedText(pair, 'countdown-date', 'Date (YYYY-MM-DD, blank for New Year)', (v) =>
    !v || parseDate(v) ? null : 'Use YYYY-MM-DD',
  );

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
  couple('enable-prayer', [
    select(
      times,
      'prayer-method',
      'Calculation method',
      methods,
      methods.map((name) => (name === 'auto' ? 'Automatic' : name.replace(/([a-z])([A-Z])/g, '$1 $2'))),
    ),
    toggle(times, 'hanafi', 'Hanafi Asr'),
    toggle(times, 'prayer-reminders', 'Prayer reminders'),
    spin(times, 'prayer-lead', 'Advance reminder (min)', 0, 60),
    toggle(times, 'prayer-pause', 'Pause music at prayer time'),
  ]);
  const weather = group(place, 'Weather');
  toggle(
    weather,
    'enable-weather',
    'MET Norway forecast',
    'Sends rounded coordinates when a weather widget is in use. Data from MET Norway, CC BY 4.0.',
  );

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
  const ai = linkAccount('gemini', settings, web);
  select(
    ai,
    'gemini-provider',
    'Service',
    ['studio', 'vertex', 'ollama', 'openai'],
    [
      'Google AI Studio (Gemini)',
      'Vertex AI Express (Gemini)',
      'Local Ollama (OpenAI-compatible)',
      'Cloud OpenAI-compatible',
    ],
  );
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
    geminiModel.sensitive = isGemini;
    aiEndpoint.sensitive = !isGemini;
    aiModel.sensitive = !isGemini;
  };
  syncAiFields();
  const aiProviderId = settings.connect('changed::gemini-provider', syncAiFields);
  unbind.push(() => settings.disconnect(aiProviderId));
  text(ai, 'translate-to', 'Translate into');
  services.add(ai);
  services.add(linkAccount('calendar', settings, web));
  window.connect('close-request', () => {
    web.destroy();
    for (const release of unbind.splice(0)) release();
    return false;
  });
}
