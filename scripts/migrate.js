// Run once with gjs -m migrate.js PREVIOUS_ID after installing the new ZIP.
// Read the two installed schemas directly. Never import another extension's code.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const current = 'mirai@local';
const [previous] = ARGV;
if (ARGV.length !== 1 || !/^[\w.-]+@[\w.-]+$/.test(previous) || previous === current)
  throw new Error('Provide the previous extension ID from gnome-extensions list --user.');

function installation(id) {
  const folder = GLib.build_filenamev([GLib.get_user_data_dir(), 'gnome-shell', 'extensions', id]);
  const manifest = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(folder + '/metadata.json')[1]));
  const name = manifest['settings-schema'];
  if (
    manifest.uuid !== id ||
    typeof name !== 'string' ||
    !name.startsWith('org.gnome.shell.extensions.') ||
    (id === current && name !== 'org.gnome.shell.extensions.mirai')
  )
    throw new Error('The installed extension metadata does not match ' + id);
  const registry = Gio.SettingsSchemaSource.new_from_directory(folder + '/schemas', null, false);
  const schema = registry.lookup(name, false);
  if (!schema?.has_key('notch-width') || !schema.has_key('notch-scale') || !schema.has_key('debug-state'))
    throw new Error('This installation has an incompatible settings schema.');
  return {schema, settings: Gio.Settings.new_full(schema, null, null)};
}

const source = installation(previous);
const target = installation(current);
if (source.schema.get_path() === target.schema.get_path())
  throw new Error('These installations already use the same settings.');

const skip = new Set(['debug-state', 'page-order', 'hidden-pages', 'credential-revision']);
const copied = new Map();
target.settings.delay();
for (const key of target.schema.list_keys()) {
  if (skip.has(key) || !source.schema.has_key(key) || target.settings.get_user_value(key)) continue;
  const value = source.settings.get_user_value(key);
  const destination = target.schema.get_key(key);
  if (!value || !value.is_of_type(destination.get_value_type()) || !destination.range_check(value)) continue;
  if (!target.settings.is_writable(key) || !target.settings.set_value(key, value))
    throw new Error('Unable to write the Mirai setting ' + key);
  copied.set(key, value);
}
target.settings.apply();
Gio.Settings.sync();
for (const [key, value] of copied) {
  if (!target.settings.get_value(key).equal(value)) throw new Error('Could not verify ' + key);
}
print('Imported ' + copied.size + ' settings. Existing Mirai preferences and the source are unchanged.');
