import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import Geoclue from 'gi://Geoclue?version=2.0';
import {credential, storeCredential, type Service} from '../core/accounts';
import {calendarLink, messageFor, modelUrl, Web, WebError} from '../core/web';
import type {Place} from '../core/prayer';

export function control(title: string, clicked: () => void, icon?: string) {
  const b = new Gtk.Button({valign: Gtk.Align.CENTER, tooltip_text: title});
  if (icon) b.icon_name = icon;
  else b.label = title;
  b.connect('clicked', clicked);
  return b;
}

export function linkAccount(service: Service, settings: Gio.Settings, web: Web) {
  const gemini = service === 'gemini';
  const group = new Adw.PreferencesGroup({
    title: gemini ? 'Ask Mirai and Translate' : 'Google Calendar',
    description: gemini
      ? 'Save a key from Google AI Studio or Vertex AI Express in GNOME Keyring. Choose the matching service. Submitted questions and translations go to Google. Avoid sensitive information.'
      : 'Use the secret iCal address from Google Calendar. Mirai can read your events and remind you. The address stays in GNOME Keyring.',
  });
  const field = new Adw.PasswordEntryRow({title: gemini ? 'Gemini API key' : 'Private iCal URL'});
  field.set_name('mirai-' + service + '-secret');
  const status = new Adw.ActionRow({title: 'Checking GNOME Keyring…'});
  const removeBtn = control('Remove', () => write(true), 'edit-delete-symbolic');
  const saveBtn = control('Save', () => write(false));
  removeBtn.sensitive = false;
  let stored = false;
  void web.run(
    service + '-status',
    (cancel) => credential(service, cancel),
    (secret) => {
      stored = !!secret;
      removeBtn.sensitive = stored;
      status.title = stored ? (gemini ? 'Connected to Gemini' : 'Calendar linked') : 'Not configured';
    },
    () => {
      stored = false;
      removeBtn.sensitive = false;
      status.title = 'Unlock GNOME Keyring to check';
    },
  );
  const write = (remove: boolean) => {
    const value = remove ? '' : field.text.trim();
    if (!remove && (gemini ? !/^[a-zA-Z0-9_-]{10,256}$/.test(value) : !calendarLink(value))) {
      status.title = gemini ? 'Enter a Gemini API key.' : 'Enter an HTTPS iCal URL from calendar.google.com.';
      return;
    }
    field.text = '';
    status.title = remove ? 'Removing…' : 'Saving…';
    saveBtn.sensitive = removeBtn.sensitive = false;
    void web.run(
      service,
      async (cancel) => {
        try {
          await storeCredential(service, value, cancel);
        } catch {
          throw new WebError('Unlock GNOME Keyring and try again.');
        }
        if (cancel.is_cancelled()) return {message: '', saved: stored};
        if (!gemini) settings.set_boolean('enable-calendar', !remove);
        settings.set_int('credential-revision', (settings.get_int('credential-revision') + 1) % 2147483647);
        if (remove) return {message: 'Removed from GNOME Keyring', saved: false};
        if (gemini) {
          status.title = 'Saved. Checking with Google…';
          try {
            const provider = settings.get_string('gemini-provider');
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
        }
        return {message: gemini ? 'Connected to Gemini' : 'Calendar linked', saved: true};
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
  status.add_suffix(removeBtn);
  status.add_suffix(saveBtn);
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
