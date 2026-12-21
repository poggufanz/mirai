import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import Geoclue from 'gi://Geoclue?version=2.0';
import {credential, storeCredential, type Service} from '../core/accounts';
import {colors, decodeCalendarFeeds, encodeCalendarFeeds, type CalendarFeed} from '../core/agenda';
import {aiEndpointUrl, calendarLink, messageFor, modelUrl, Web, WebError} from '../core/web';
import {normalizeCalendarUrl} from '../core/url';
import type {Place} from '../core/prayer';

export function control(title: string, clicked: () => void, icon?: string) {
  const b = new Gtk.Button({valign: Gtk.Align.CENTER, tooltip_text: title});
  if (icon) b.icon_name = icon;
  else b.label = title;
  b.connect('clicked', clicked);
  return b;
}

function confirmDestructive(
  anchor: Gtk.Widget,
  heading: string,
  body: string,
  confirmLabel: string,
  onConfirm: () => void,
) {
  const root = anchor.get_root();
  const dialog = new Adw.AlertDialog({heading, body});
  dialog.add_response('cancel', 'Cancel');
  dialog.add_response('confirm', confirmLabel);
  dialog.set_response_appearance('confirm', Adw.ResponseAppearance.DESTRUCTIVE);
  dialog.connect('response', (_d, id) => {
    if (id === 'confirm') onConfirm();
  });
  dialog.present(root instanceof Gtk.Widget ? root : null);
}

export function linkAccount(
  service: 'gemini' | 'calendar',
  settings: Gio.Settings,
  web: Web,
  leadRows: Adw.PreferencesRow[] = [],
) {
  if (service === 'calendar') return linkCalendars(settings, web);
  const group = new Adw.PreferencesGroup({
    title: 'Ask Mirai and Translate',
    description:
      'Use Google Gemini (AI Studio or Vertex AI Express), local Ollama on loopback, or an OpenAI-compatible HTTPS API. Keys stay in GNOME Keyring.',
  });
  for (const row of leadRows) group.add(row);
  const field = new Adw.PasswordEntryRow({title: 'API key'});
  field.set_name('mirai-gemini-secret');
  const status = new Adw.ActionRow({title: 'Checking GNOME Keyring…'});
  const removeBtn = control(
    'Remove',
    () =>
      confirmDestructive(
        status,
        'Remove saved API key?',
        'This deletes the stored key from GNOME Keyring.',
        'Remove',
        () => write(true),
      ),
    'edit-delete-symbolic',
  );
  const saveBtn = control('Save', () => write(false));
  removeBtn.sensitive = false;
  let stored = false;
  const activeSlot = (): Service =>
    settings.get_string('gemini-provider') === 'openai' ? 'openai' : 'gemini';
  const refreshStatus = () => {
    const provider = settings.get_string('gemini-provider');
    if (provider === 'ollama') {
      stored = false;
      field.visible = false;
      saveBtn.visible = false;
      removeBtn.visible = false;
      status.title = 'No API key required for local Ollama';
      return;
    }
    field.visible = true;
    saveBtn.visible = true;
    removeBtn.visible = true;
    field.sensitive = true;
    saveBtn.sensitive = true;
    const slot = activeSlot();
    status.title = 'Checking GNOME Keyring…';
    void web.run(
      'ai-status',
      (cancel) => credential(slot, cancel),
      (secret) => {
        if (activeSlot() !== slot || settings.get_string('gemini-provider') === 'ollama') return;
        stored = !!secret;
        removeBtn.sensitive = stored;
        status.title = stored
          ? slot === 'openai'
            ? 'Connected to OpenAI-compatible API'
            : 'Connected to Gemini'
          : 'Not configured';
      },
      () => {
        stored = false;
        removeBtn.sensitive = false;
        status.title = 'Unlock GNOME Keyring to check';
      },
    );
  };
  const write = (remove: boolean) => {
    const provider = settings.get_string('gemini-provider');
    if (provider === 'ollama') return;
    const slot = activeSlot();
    const isGemini = slot === 'gemini';
    const value = remove ? '' : field.text.trim();
    if (
      !remove &&
      (isGemini
        ? !/^[a-zA-Z0-9_-]{10,256}$/.test(value)
        : !value || /[\s\r\n\0]/.test(value) || value.length < 6 || value.length > 512)
    ) {
      status.title = isGemini ? 'Enter a Gemini API key.' : 'Enter a valid API key.';
      return;
    }
    field.text = '';
    status.title = remove ? 'Removing…' : 'Saving…';
    saveBtn.sensitive = removeBtn.sensitive = false;
    void web.run(
      'ai-secret',
      async (cancel) => {
        try {
          await storeCredential(slot, value, cancel);
        } catch {
          throw new WebError('Unlock GNOME Keyring and try again.');
        }
        if (cancel.is_cancelled()) return {message: '', saved: stored};
        settings.set_int('credential-revision', (settings.get_int('credential-revision') + 1) % 2147483647);
        if (remove) return {message: 'Removed from GNOME Keyring', saved: false};
        if (isGemini) {
          status.title = 'Saved. Checking with Google…';
          try {
            const url = modelUrl(settings.get_string('gemini-model'), provider);
            if (provider === 'vertex')
              await web.get(url + ':countTokens', cancel, {
                key: value,
                body: {contents: [{role: 'user', parts: [{text: 'Mirai'}]}]},
              });
            else await web.get(url, cancel, {key: value});
          } catch (error) {
            return {message: 'Saved, but check failed: ' + messageFor(error), saved: true};
          }
          return {message: 'Connected to Gemini', saved: true};
        }
        let endpointUrl = '';
        try {
          endpointUrl = aiEndpointUrl('openai', settings.get_string('ai-endpoint'));
        } catch (error) {
          return {message: 'Saved, but check endpoint: ' + messageFor(error), saved: true};
        }
        status.title = 'Saved. Verifying endpoint…';
        try {
          const modelsUrl = endpointUrl.replace(/\/chat\/completions$/, '/models');
          await web.get(modelsUrl, cancel, {bearer: value, publicOnly: true, maxBytes: 128 * 1024});
          return {message: 'Connected to OpenAI-compatible API', saved: true};
        } catch (error) {
          return {message: 'Saved, but check failed: ' + messageFor(error), saved: true};
        }
      },
      ({message, saved}) => {
        stored = saved;
        status.title = message;
        saveBtn.sensitive = true;
        removeBtn.sensitive = stored;
      },
      (message) => {
        status.title = message;
        saveBtn.sensitive = true;
        removeBtn.sensitive = stored;
      },
    );
  };
  const providerId = settings.connect('changed::gemini-provider', () => refreshStatus());
  group.connect('destroy', () => settings.disconnect(providerId));
  refreshStatus();
  status.add_suffix(removeBtn);
  status.add_suffix(saveBtn);
  group.add(field);
  group.add(status);
  return group;
}

function linkCalendars(settings: Gio.Settings, web: Web) {
  const group = new Adw.PreferencesGroup({
    title: 'Calendars',
    description:
      'Add one or more HTTPS or webcal iCal feeds from Google Calendar, Nextcloud, Fastmail, Outlook or iCloud. Addresses stay in GNOME Keyring.',
  });
  const nameField = new Adw.EntryRow({title: 'Calendar name (optional)'});
  const field = new Adw.PasswordEntryRow({title: 'Private iCal URL'});
  field.set_name('mirai-calendar-secret');
  const colorList = Gtk.StringList.new(['Blue', 'Mint', 'Amber', 'Violet', 'Rose']);
  const colorDrop = new Gtk.DropDown({model: colorList, valign: Gtk.Align.CENTER});
  const status = new Adw.ActionRow({title: 'Checking GNOME Keyring…'});
  const addBtn = control('Add', () => addFeed());
  const feedRows: Gtk.Widget[] = [];
  let feeds: CalendarFeed[] = [];

  const bumpRevision = () => {
    settings.set_int('credential-revision', (settings.get_int('credential-revision') + 1) % 2147483647);
  };

  const persistFeeds = (next: CalendarFeed[], message: string) => {
    addBtn.sensitive = false;
    status.title = 'Saving…';
    const payload = next.length ? encodeCalendarFeeds(next) : '';
    void web.run(
      'calendar',
      async (cancel) => {
        try {
          await storeCredential('calendar', payload, cancel);
        } catch {
          throw new WebError('Unlock GNOME Keyring and try again.');
        }
        return next;
      },
      (saved) => {
        feeds = saved;
        addBtn.sensitive = true;
        settings.set_boolean('enable-calendar', saved.some((f) => f.enabled));
        bumpRevision();
        renderFeeds();
        status.title = message;
      },
      (msg) => {
        addBtn.sensitive = true;
        status.title = msg;
      },
    );
  };

  const renderFeeds = () => {
    const colorNames = ['Blue', 'Mint', 'Amber', 'Violet', 'Rose'];
    for (const old of feedRows.splice(0)) group.remove(old);
    for (const feed of feeds) {
      const row = new Adw.ActionRow({
        title: feed.name,
        subtitle: (colorNames[feed.color] ?? 'Blue') + ' · iCal feed',
      });
      const recolorBtn = control(
        'Change color for ' + feed.name,
        () => {
          const nextColor = (feed.color + 1) % colors.length;
          const next = feeds.map((f) => (f.id === feed.id ? {...f, color: nextColor} : f));
          persistFeeds(next, 'Updated calendar color');
        },
        'color-select-symbolic',
      );
      const renameBtn = control(
        'Rename ' + feed.name,
        () => {
          const root = row.get_root();
          const dialog = new Gtk.Window({
            title: 'Rename calendar',
            transient_for: root instanceof Gtk.Window ? root : undefined,
            modal: true,
            resizable: false,
            default_width: 340,
          });
          const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 12,
            margin_top: 16,
            margin_bottom: 16,
            margin_start: 16,
            margin_end: 16,
          });
          const entry = new Gtk.Entry({text: feed.name, max_length: 64});
          const actions = new Gtk.Box({spacing: 8, halign: Gtk.Align.END});
          const save = () => {
            const renamed = entry.text.trim().slice(0, 64);
            if (!renamed) return;
            const next = feeds.map((f) => (f.id === feed.id ? {...f, name: renamed} : f));
            dialog.close();
            persistFeeds(next, 'Renamed calendar');
          };
          entry.connect('activate', save);
          actions.append(control('Cancel', () => dialog.close()));
          actions.append(control('Save', save));
          box.append(entry);
          box.append(actions);
          dialog.set_child(box);
          dialog.present();
        },
        'document-edit-symbolic',
      );
      const toggle = new Gtk.Switch({active: feed.enabled, valign: Gtk.Align.CENTER});
      toggle.connect('notify::active', () => {
        if (toggle.active === feed.enabled) return;
        const next = feeds.map((f) => (f.id === feed.id ? {...f, enabled: toggle.active} : f));
        persistFeeds(next, toggle.active ? 'Calendar enabled' : 'Calendar paused');
      });
      const del = control(
        'Remove ' + feed.name,
        () =>
          confirmDestructive(
            row,
            'Remove "' + feed.name + '"?',
            'This deletes the saved iCal feed URL from GNOME Keyring.',
            'Remove',
            () => {
              const next = feeds.filter((f) => f.id !== feed.id);
              persistFeeds(next, next.length ? 'Calendar removed' : 'Removed from GNOME Keyring');
            },
          ),
        'edit-delete-symbolic',
      );
      row.add_suffix(recolorBtn);
      row.add_suffix(renameBtn);
      row.add_suffix(toggle);
      row.add_suffix(del);
      group.add(row);
      feedRows.push(row);
    }
  };

  const addFeed = () => {
    const raw = field.text.trim();
    const url = normalizeCalendarUrl(raw);
    if (!url || !calendarLink(raw)) {
      status.title = 'Enter a public HTTPS or webcal iCal URL.';
      return;
    }
    if (feeds.length >= 8) {
      status.title = 'Up to 8 calendars are supported.';
      return;
    }
    if (feeds.some((f) => f.url === url)) {
      status.title = 'That calendar feed is already added.';
      return;
    }
    const name = nameField.text.trim().slice(0, 64) || 'Calendar ' + (feeds.length + 1);
    const color = colorDrop.selected >= 0 && colorDrop.selected <= 4 ? colorDrop.selected : feeds.length % 5;
    field.text = '';
    nameField.text = '';
    colorDrop.selected = (color + 1) % colors.length;
    const next = [...feeds, {id: GLib.uuid_string_random(), name, url, color, enabled: true}];
    addBtn.sensitive = false;
    status.title = 'Saving and checking calendar…';
    void web.run(
      'calendar',
      async (cancel) => {
        try {
          await storeCredential('calendar', encodeCalendarFeeds(next), cancel);
        } catch {
          throw new WebError('Unlock GNOME Keyring and try again.');
        }
        try {
          const sample = await web.get(url, cancel, {maxBytes: 256 * 1024, publicOnly: true});
          if (!sample.includes('BEGIN:VCALENDAR'))
            return {saved: next, message: 'Saved, but the URL did not return an iCal calendar.'};
          return {saved: next, message: 'Calendar linked and verified'};
        } catch (error) {
          return {saved: next, message: 'Saved, but check failed: ' + messageFor(error)};
        }
      },
      ({saved, message}) => {
        feeds = saved;
        addBtn.sensitive = true;
        settings.set_boolean('enable-calendar', saved.some((f) => f.enabled));
        bumpRevision();
        renderFeeds();
        status.title = message;
      },
      (msg) => {
        addBtn.sensitive = true;
        status.title = msg;
      },
    );
  };

  void web.run(
    'calendar-status',
    (cancel) => credential('calendar', cancel),
    (secret) => {
      feeds = decodeCalendarFeeds(secret);
      renderFeeds();
      status.title = feeds.length
        ? feeds.length + (feeds.length === 1 ? ' calendar linked' : ' calendars linked')
        : 'Not configured';
    },
    () => {
      status.title = 'Unlock GNOME Keyring to check';
    },
  );

  status.add_suffix(colorDrop);
  status.add_suffix(addBtn);
  group.add(nameField);
  group.add(field);
  group.add(status);
  return group;
}

export function locationRow(web: Web, apply: (place: Place) => void) {
  const row = new Adw.ActionRow({
    title: 'Use my location',
    subtitle: 'Ask GeoClue once and save rounded coordinates.',
  });
  const use = control('Locate', () => {
    use.sensitive = false;
    row.subtitle = 'Getting your approximate location…';
    void web.run(
      'location',
      (cancel) =>
        new Promise<Place>((resolve, reject) => {
          Geoclue.Simple.new(
            'org.gnome.Shell.Extensions',
            Geoclue.AccuracyLevel.NEIGHBORHOOD,
            cancel,
            (_, result) => {
              try {
                const session = Geoclue.Simple.new_finish(result);
                const location = session.get_location();
                session.get_client()?.call_stop(null, null);
                if (!location) throw new Error();
                const rounded = (n: number) => Math.round(n * 100) / 100;
                resolve({
                  name: 'My location',
                  lat: rounded(location.latitude),
                  lon: rounded(location.longitude),
                  zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                });
              } catch {
                reject(new WebError('Location unavailable. Choose a city or enter coordinates.'));
              }
            },
          );
        }),
      (place) => {
        apply(place);
        row.subtitle = 'Location saved to two decimal places.';
        use.sensitive = true;
      },
      (message) => {
        row.subtitle = message;
        use.sensitive = true;
      },
    );
  });
  row.add_suffix(use);
  return row;
}
