// A separate Wayland client for exercising the tray with native file transfers.
import Gtk from 'gi://Gtk?version=4.0';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
Gtk.init();
const dir = GLib.getenv('MIRAI_TEST_OUTPUT');
const file = Gio.File.new_for_path(dir + '/transfer sample.txt');
GLib.file_set_contents(file.get_path(), 'File shelf transfer');
const files = ['agenda', 'notes'].map((name) => {
  const item = Gio.File.new_for_path(dir + '/' + name + '.txt');
  GLib.file_set_contents(item.get_path(), 'Original content');
  return item;
});
const win = new Gtk.Window({
  title: 'Notch transfer test',
  decorated: false,
  default_width: 240,
  default_height: 160,
});
const source = new Gtk.DragSource({actions: Gdk.DragAction.COPY});
source.connect('prepare', () => {
  if (GLib.file_test(dir + '/offer-text', GLib.FileTest.EXISTS))
    return Gdk.ContentProvider.new_for_value('Text from another app');
  const offer = GLib.file_test(dir + '/multiple', GLib.FileTest.EXISTS) ? files : [file];
  return Gdk.ContentProvider.new_for_value(Gdk.FileList.new_from_array(offer));
});
const drop = Gtk.DropTarget.new(Gdk.FileList.$gtype, Gdk.DragAction.COPY);
drop.connect('drop', (_target, items) => {
  GLib.file_set_contents(
    dir + '/received',
    items
      .get_files()
      .map((f) => f.get_uri())
      .join('\n'),
  );
  return true;
});
const textTarget = Gtk.DropTarget.new(GObject.TYPE_STRING, Gdk.DragAction.COPY);
textTarget.connect('drop', (_target, text) => {
  if (typeof text !== 'string') return false;
  GLib.file_set_contents(dir + '/text-received', text);
  return true;
});
win.add_controller(source);
win.add_controller(textTarget);
win.add_controller(drop);
win.set_child(new Gtk.Label({label: 'Transfer file'}));
win.present();
new GLib.MainLoop(null, false).run();
