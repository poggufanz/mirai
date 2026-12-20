import Gio from 'gi://Gio';
import Secret from 'gi://Secret?version=1';

const schema = Secret.Schema.new('org.gnome.shell.extensions.mirai', Secret.SchemaFlags.NONE, {
  service: Secret.SchemaAttributeType.STRING,
});

export type Service = 'gemini' | 'openai' | 'calendar';

export function credential(service: Service, cancel: Gio.Cancellable) {
  return new Promise<string | null>((resolve, reject) => {
    Secret.password_lookup(schema, {service}, cancel, (_source, result) => {
      try {
        resolve(Secret.password_lookup_finish(result) || null);
      } catch {
        reject(new Error('Unlock GNOME Keyring and try again.'));
      }
    });
  });
}

export function storeCredential(service: Service, value: string, cancel: Gio.Cancellable) {
  return new Promise<void>((resolve, reject) => {
    const title =
      service === 'gemini'
        ? 'Mirai · Gemini API key'
        : service === 'openai'
          ? 'Mirai · OpenAI-compatible API key'
          : 'Mirai · Calendars';
    const failed = () => reject(new Error('Unable to access GNOME Keyring.'));
    if (!value) {
      Secret.password_clear(schema, {service}, cancel, (_source, result) => {
        try {
          Secret.password_clear_finish(result);
          resolve();
        } catch {
          failed();
        }
      });
      return;
    }
    Secret.password_store(
      schema,
      {service},
      Secret.COLLECTION_DEFAULT,
      title,
      value,
      cancel,
      (_source, result) => {
        try {
          if (Secret.password_store_finish(result)) resolve();
          else failed();
        } catch {
          failed();
        }
      },
    );
  });
}
