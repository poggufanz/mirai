// Load the installed GNOME preferences resources in the isolated display session.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
Adw.init();
const resource = Gio.Resource.load('/usr/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource');
Gio.resources_register(resource);
const dir = Gio.File.new_for_path(GLib.get_user_data_dir() + '/gnome-shell/extensions/mirai@local');
const metadata = JSON.parse(new TextDecoder().decode(dir.get_child('metadata.json').load_contents(null)[1]));
const {default: Prefs} = await import(dir.get_child('prefs.js').get_uri());
const prefs = new Prefs({...metadata, dir, path: dir.get_path()});
const win = new Adw.PreferencesWindow({title: 'Notch preferences audit'});
await prefs.fillPreferencesWindow(win);
win.present();
const wait = (ms) =>
  new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    }),
  );
await wait(800);
function* walk(node) {
  yield node;
  for (let c = node.get_first_child(); c; c = c.get_next_sibling()) yield* walk(c);
}
const rows = [...walk(win)];
const numbers = rows.filter((node) => node instanceof Adw.SpinRow);
const toggles = rows.filter((node) => node instanceof Adw.SwitchRow);
const combos = rows.filter((node) => node instanceof Adw.ComboRow);
const passwords = rows.filter((node) => node instanceof Adw.PasswordEntryRow);
const settings = prefs.getSettings();
if (
  !win.get_mapped() ||
  numbers.length < 16 ||
  toggles.length < 29 ||
  combos.length < 6 ||
  passwords.length !== 2
)
  throw Error(
    'Incomplete preferences ' + [numbers.length, toggles.length, combos.length, passwords.length].join('/'),
  );
for (const row of numbers) {
  const key = row.get_name().slice(6);
  row.value += row.adjustment.step_increment;
  if (Math.abs(settings.get_value(key).unpack() - row.value) > 0.001) throw Error(key);
  settings.reset(key);
}
for (const row of toggles) {
  const key = row.get_name().slice(6);
  if (
    ['enable-calendar', 'enable-lyrics', 'enable-weather', 'enable-clipboard', 'update-alerts'].includes(key)
  )
    continue;
  const previous = settings.get_boolean(key);
  row.active = !previous;
  if (settings.get_boolean(key) === previous) throw Error(key);
  settings.reset(key);
}
const left = combos.find((row) => row.get_name() === 'mirai-widget-left');
left.selected = 8;
if (settings.get_string('widget-left') !== 'moon' || settings.get_string('widget-right') !== 'tasks')
  throw Error('Two widget swap failed');
settings.reset('widget-left');
settings.reset('widget-right');
const appearance = combos.find((row) => row.get_name() === 'mirai-appearance');
if (settings.get_string('appearance') !== 'sky-solid') throw Error('New installations must use sky-solid');
appearance.selected = 1;
if (settings.get_string('appearance') !== 'sky-glass') throw Error('Sky glass style not applied');
appearance.selected = 3;
if (settings.get_string('appearance') !== 'black') throw Error('Pitch black style not applied');
appearance.selected = 4;
if (settings.get_string('appearance') !== 'glass') throw Error('Glass style not applied');
appearance.selected = 5;
if (settings.get_string('appearance') !== 'classic') throw Error('Classic style not applied');
settings.reset('appearance');
const mediaArt = combos.find((row) => row.get_name() === 'mirai-media-art');
if (settings.get_string('media-art') !== 'album') throw Error('Default media-art must be album');
mediaArt.selected = 1;
if (settings.get_string('media-art') !== 'planet') throw Error('Planet artwork preset not applied');
mediaArt.selected = 3;
if (settings.get_string('media-art') !== 'space') throw Error('Outer space artwork preset not applied');
settings.reset('media-art');
win.close();
await wait(300);
print(
  'GTK ' +
    Gtk.get_major_version() +
    ' preferences bindings passed for ' +
    numbers.length +
    ' controls and ' +
    toggles.length +
    ' switches',
);
