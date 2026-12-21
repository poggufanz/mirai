"""Check the exact packaged bytes and the local GNOME target."""
import json
from pathlib import Path
import re
from subprocess import check_output
from zipfile import ZipFile

dist = Path('dist')
manifest = json.loads((dist / 'metadata.json').read_text())
version = check_output(['gnome-shell', '--version'], text=True).strip()
major = re.search(r'GNOME Shell (\d+)', version)[1]
uuid = 'mirai@local'
schema = 'org.gnome.shell.extensions.mirai'
if (manifest['name'] != 'Mirai' or manifest['uuid'] != uuid or manifest['settings-schema'] != schema
        or major not in manifest['shell-version'] or not {'46', '50', '51'}.issubset(manifest['shell-version'])):
    raise SystemExit(f'Incorrect extension metadata for {version}')
css = re.sub(r'/\*.*?\*/', '', (dist / 'stylesheet.css').read_text(), flags=re.S)
selectors = set(re.findall(r'[.#]([a-z][a-z0-9-]*)', re.sub(r'\{[^}]*\}', '', css)))
unexpected = {name for name in selectors if not name.startswith('mirai-') and name != 'hint-text'}
if unexpected or 'mirai-header' not in selectors:
    raise SystemExit(f'Unexpected Shell style names {sorted(unexpected)}')
for source in (Path('src') / 'ui').glob('*.ts'):
    keys = re.findall(r"(?:setenv|getenv)\('([A-Z_]+)'", source.read_text())
    if any(not key.startswith(('MIRAI_', 'GDK_')) for key in keys):
        raise SystemExit(f'Unexpected environment variable in {source}')
entries = {'extension.js', 'prefs.js', 'tray.js', 'metadata.json', 'stylesheet.css',
           'paper-sky.svg', 'art-planet.png', 'art-sky.png', 'art-space.png',
           'art-aurora.png', 'art-sunset.png', 'art-sakura.png',
           'calendar.js', 'ocr.py', 'spectrum.py', 'mirror.py', 'THIRD_PARTY_NOTICES', f'schemas/{schema}.gschema.xml'}
with ZipFile(f'{uuid}.shell-extension.zip') as archive:
    names = [entry.filename for entry in archive.infolist() if not entry.is_dir()]
    if sorted(names) != sorted(entries):
        raise SystemExit(f'Unexpected package contents {names}')
    for name in entries:
        data = (dist / name).read_bytes()
        if not data or data != archive.read(name):
            raise SystemExit(f'Stale package file {name}')
        if name.endswith('.js'):
            for line in data.decode().splitlines():
                if line.startswith('import ') and not re.search(r"""['"](?:gi://|resource:///org/gnome/)""", line):
                    raise SystemExit(f'Unresolved import in {name} {line}')
                if re.search(r'\b(imports\.|require\(|import\()', line):
                    raise SystemExit(f'Unexpected module loader in {name}')
for source in Path('src').rglob('*.ts'):
    if re.search(r'@ts-(nocheck|ignore|expect-error)|\bimports\.', source.read_text()):
        raise SystemExit(f'Legacy imports or suppressed type checks in {source}')
lifecycle = {
    'extension.ts': ('override enable()', 'override disable()', 'this.notch?.destroy()', 'this.notch = undefined'),
    'core/lifetime.ts': ('GLib.Source.remove(', 'object.disconnect('),
    'core/mpris.ts': ('signal_unsubscribe(', 'this.cancel.cancel()', 'this.players.clear()'),
    'core/system.ts': ('injection.clear()', 'cancel.cancel()', 'this.sink.close()'),
    'ui/notch.ts': ('removeChrome(', 'this.life.close()', 'this.actor.destroy()', 'this.card.destroy()', 'this.shelf.destroy()'),
    'ui/dateBar.ts': ('slot.set_child(date)', 'date.x_expand = expand', 'this.host.destroy()', 'this.life.close()'),
    'core/channel.ts': ('connection.close(', 'service.close()'),
    'core/spectrum.ts': ('force_exit()', 'this.cancel?.cancel()'),
    'core/mirror.ts': ('force_exit()', 'this.cancel?.cancel()'),
    'ui/shelf.ts': ( 'this.closeTray()', 'this.life.close()'),
    'prefs/rows.ts': ('Gio.Settings.unbind(',),
}
for name, checks in lifecycle.items():
    text = (Path('src') / name).read_text()
    for check in checks:
        if check not in text:
            raise SystemExit(f'Review cleanup in {name}, missing {check}')
print(f'{version} metadata, Mirai style names, archive, imports and teardown checks passed')
