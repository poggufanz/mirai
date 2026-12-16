"""A real session-bus MPRIS fixture, scoped to the nested desktop."""
import os
import sys
from pathlib import Path
from gi.repository import Gio, GLib

out = Path(os.environ["MIRAI_TEST_OUTPUT"])
bus = Gio.bus_get_sync(Gio.BusType.SESSION)
path = "/org/mpris/MediaPlayer2"
player = "org.mpris.MediaPlayer2.Player"
base = "org.mpris.MediaPlayer2"
properties = {
    "PlaybackStatus": ("s", "Playing"), "Rate": ("d", 1.0), "Position": ("x", 30000000),
    "CanPlay": ("b", True), "CanPause": ("b", True), "CanSeek": ("b", True),
    "CanGoPrevious": ("b", True), "CanGoNext": ("b", True), "CanControl": ("b", True),
    "Metadata": ("a{sv}", {
        "xesam:title": GLib.Variant("s", "Across the Quiet Islands · Live at the Northern Lights Festival"),
        "xesam:artist": GLib.Variant("as", ["North", "South"]),
        "mpris:trackid": GLib.Variant("o", "/track/1"),
        "mpris:artUrl": GLib.Variant("s", (Path.cwd() / "dist/paper-sky.svg").as_uri()),
        "mpris:length": GLib.Variant("x", 120000000),
    })
}
second = '--second' in sys.argv
if second:
    properties['PlaybackStatus'] = ('s', 'Paused')
    properties['Metadata'][1]['xesam:title'] = GLib.Variant('s', 'Morning signal')
    properties['Metadata'][1]['mpris:trackid'] = GLib.Variant('o', '/track/2')
    from PIL import Image
    art = out / 'warm-cover.png'
    Image.new('RGB', (32, 32), (220, 55, 60)).save(art)
    properties['Metadata'][1]['mpris:artUrl'] = GLib.Variant("s", art.as_uri())


def get_property(_conn, _sender, _path, interface, name):
    if interface == base:
        return GLib.Variant("s", "Audit player")
    return GLib.Variant(*properties[name])

def call(_conn, _sender, _path, _interface, method, params, invocation):
    with (out / "commands").open("a") as log:
        print(method, params.unpack(), file=log)
    if method == "Pause":
        properties["PlaybackStatus"] = ("s", "Paused")
    if method == "PlayPause":
        properties["PlaybackStatus"] = ("s", "Paused" if properties["PlaybackStatus"][1] == "Playing" else "Playing")
    if method == "SetPosition":
        properties["Position"] = ("x", params.unpack()[1])
    invocation.return_value(None)
    changed = {k: GLib.Variant(*properties[k]) for k in ["PlaybackStatus", "Position"]}
    bus.emit_signal(None, path, "org.freedesktop.DBus.Properties", "PropertiesChanged",
                    GLib.Variant("(sa{sv}as)", (player, changed, [])))

fields = ''.join(f'<property name="{k}" type="{v[0]}" access="read"/>' for k, v in properties.items())
xml = f'''<node>
  <interface name="{base}"><property name="Identity" type="s" access="read"/></interface>
  <interface name="{player}">{fields}
    <method name="PlayPause"/><method name="Pause"/><method name="Next"/><method name="Previous"/>
    <method name="SetPosition"><arg type="o" direction="in"/><arg type="x" direction="in"/></method>
  </interface></node>'''
info = Gio.DBusNodeInfo.new_for_xml(xml)
for iface in info.interfaces:
    bus.register_object(path, iface, call, get_property, None)
Gio.bus_own_name_on_connection(bus, base + (".Radio" if second else ".Nightwave"), Gio.BusNameOwnerFlags.NONE, None, None)
GLib.MainLoop().run()
