import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {activities, allPages, pages, widgetIds, widgets} from '../core/pages';
import {cities, methods, type Place} from '../core/prayer';
import {Web} from '../core/web';
import {checkRelease} from '../core/process';
import {installedVersion, releasesUrl} from '../core/releases';
import {control, linkAccount, locationRow} from './services';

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
  }
  function text(g: Adw.PreferencesGroup, key: string, title: string) {
    bind(key, new Adw.EntryRow({title}), 'text', g);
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
  spin(behavior, 'hover-delay', 'Hover delay (ms)', 100, 1500, 20);
  toggle(behavior, 'hide-fullscreen', 'Hide in fullscreen', 'Hide when any display is fullscreen');
  toggle(
    behavior,
    'battery-saver',
    'Battery saver',
    'Reduce animations and disable background blur while discharging',
  );
  const hud = group(main, 'System indicators', 'Critical and actionable notifications stay in GNOME.');
  toggle(hud, 'enable-hud', 'Show live system updates');
  for (const [id, label] of [
    ['volume', 'Volume'],
    ['brightness', 'Brightness'],
    ['battery', 'Power and charging'],
    ['keyboard', 'Caps Lock and input language'],
    ['banners', 'Simple notification banners'],
  ])
    toggle(hud, 'notify-' + id, label);
  spin(hud, 'hud-duration', 'Indicator duration (ms)', 600, 8000, 100);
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
  select(
    media,
    'media-art',
    'Media artwork',
    ['album', 'planet', 'sky', 'space', 'aurora', 'sunset', 'sakura'],
    ['Album artwork', 'Planet', 'Sky', 'Outer space', 'Aurora', 'Sunset', 'Sakura'],
  );
  toggle(
    media,
    'enable-lyrics',
    'Synced lyrics',
    'Send the song title, artist and duration to LRCLIB for matching.',
  );
  toggle(media, 'compact-lyrics', 'Show the current line in the top bar');
  toggle(
    media,
    'split-lyrics',
    'Side-by-side lyrics player',
    'Place playback controls on the left and larger synced lyrics on the right.',
  );
  toggle(
    media,
    'enable-clipboard',
    'Clipboard history',
    'Saves copied text in memory until disabled or signed out. Sensitive text may be included.',
  );
  spin(media, 'history-size', 'Recent texts', 5, 100, 5);

  const daily = page('Daily', 'alarm-symbolic');
  const focus = group(daily, 'Pomodoro', 'Changing a duration or round length resets the current round.');
  spin(focus, 'focus-minutes', 'Focus (min)', 1, 120);
  spin(focus, 'break-minutes', 'Short break (min)', 1, 60);
  spin(focus, 'long-break-minutes', 'Long break (min)', 1, 90);
  spin(focus, 'round-length', 'Sessions per round', 1, 12);
  toggle(focus, 'auto-start-break', 'Start breaks automatically');
  toggle(focus, 'auto-start-focus', 'Start the next focus session automatically');
  const water = group(daily, 'Water');
  spin(water, 'water-goal', 'Daily goal (ml)', 250, 6000, 50);
  spin(water, 'glass-size', 'One drink (ml)', 50, 1000, 50);
  toggle(water, 'water-reminders', 'Water reminders');
  spin(water, 'water-interval', 'Reminder interval (min)', 10, 240, 5);
  const calendar = group(daily, 'Tasks');
  toggle(calendar, 'task-reminders', 'Remind me at the start and end of tasks');
  toggle(calendar, 'manual-order', 'Manual task order');
  toggle(calendar, 'enable-calendar', 'Read Google Calendar', 'Add your secret iCal address under Services.');
  spin(calendar, 'calendar-lead', 'Before events (min)', 0, 120, 5);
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
  text(pair, 'world-zone-one', 'First time zone');
  text(pair, 'world-zone-two', 'Second time zone');
  text(pair, 'countdown-name', 'Countdown name');
  text(pair, 'countdown-date', 'Date (YYYY-MM-DD, blank for New Year)');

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
  text(city, 'city-zone', 'Time zone');
  const times = group(
    place,
    'Prayer times',
    'Automatic selection uses the city’s time zone. Check times against your local mosque.',
  );
  select(
    times,
    'prayer-method',
    'Calculation method',
    methods,
    methods.map((name) => (name === 'auto' ? 'Automatic' : name.replace(/([a-z])([A-Z])/g, '$1 $2'))),
  );
  toggle(times, 'hanafi', 'Hanafi Asr');
  toggle(times, 'prayer-reminders', 'Prayer reminders');
  spin(times, 'prayer-lead', 'Advance reminder (min)', 0, 60);
  toggle(times, 'prayer-pause', 'Pause music at prayer time');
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
    'Enter a GTK accelerator such as &lt;Control&gt;&lt;Alt&gt;space. Clear a field and apply to unbind it.',
  );
  for (const [key, name] of [
    ['mirai-ask', 'Ask Mirai'],
    ['mirai-ocr', 'Smart OCR'],
  ]) {
    const input = new Adw.EntryRow({
      title: name,
      text: settings.get_strv(key)[0] ?? '',
      show_apply_button: true,
    });
    input.connect('apply', () => {
      const value = input.text.trim();
      const [ok, sym, mods] = Gtk.accelerator_parse(value);
      if (value && (!ok || !mods || !Gtk.accelerator_valid(sym, mods))) {
        input.title = name + ' · Invalid shortcut';
        return;
      }
      settings.set_strv(key, value ? [Gtk.accelerator_name(sym, mods!)] : []);
      input.title = name;
    });
    shortcuts.add(input);
  }
  toggle(
    shortcuts,
    'enable-ocr',
    'Offline text recognition',
    'Copies text from a selected region using Tesseract. The default shortcut leaves Ubuntu Terminal available.',
  );
  text(shortcuts, 'ocr-language', 'Installed Tesseract languages (e.g. eng+ind)');
  const ai = linkAccount('gemini', settings, web);
  select(ai, 'gemini-provider', 'Service', ['studio', 'vertex'], ['Google AI Studio', 'Vertex AI Express']);
  text(ai, 'gemini-model', 'Gemini model');
  text(ai, 'translate-to', 'Translate into');
  services.add(ai);
  services.add(linkAccount('calendar', settings, web));
  window.connect('close-request', () => {
    web.destroy();
    for (const release of unbind.splice(0)) release();
    return false;
  });
}
