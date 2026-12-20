// Pure backup codec for Mirai GSettings. Never includes GNOME Keyring secrets.
export const backupSchema = 'mirai-backup-v1';
export const skippedKeys = new Set([
  'debug-state',
  'credential-revision',
  'page-order',
  'hidden-pages',
  'rates-cache',
]);
export const personalKeys = new Set(['tasks', 'daily-log', 'note', 'notes']);

export type BackupPayload = {
  schema: typeof backupSchema;
  version: 1;
  settings: Record<string, unknown>;
};

export function exportBackup(
  entries: Record<string, unknown>,
  includePersonal = false,
): string {
  const settings: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (skippedKeys.has(key)) continue;
    if (!includePersonal && personalKeys.has(key)) continue;
    settings[key] = value;
  }
  const payload: BackupPayload = {
    schema: backupSchema,
    version: 1,
    settings,
  };
  return JSON.stringify(payload, null, 2);
}

export function parseBackup(raw: string): BackupPayload | {error: string} {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {error: 'Invalid JSON backup file.'};
  }
  if (!data || typeof data !== 'object' || Array.isArray(data))
    return {error: 'Backup file has an invalid format.'};
  const record = data as Partial<BackupPayload>;
  if (record.schema !== backupSchema || record.version !== 1)
    return {error: 'Unsupported backup schema or version.'};
  if (!record.settings || typeof record.settings !== 'object' || Array.isArray(record.settings))
    return {error: 'Backup file is missing settings.'};
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record.settings)) {
    if (skippedKeys.has(key)) continue;
    cleaned[key] = value;
  }
  return {schema: backupSchema, version: 1, settings: cleaned};
}
