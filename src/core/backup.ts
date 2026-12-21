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
export const routingKeys = new Set(['gemini-provider', 'ai-endpoint', 'ai-model', 'gemini-model']);

export type BackupPayload = {
  schema: typeof backupSchema;
  version: 1;
  settings: Record<string, unknown>;
  personal: Record<string, unknown>;
  routing: Record<string, unknown>;
};

export function exportBackup(
  entries: Record<string, unknown>,
  includePersonal = false,
  includeRouting = false,
): string {
  const settings: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (skippedKeys.has(key)) continue;
    if (!includePersonal && personalKeys.has(key)) continue;
    if (!includeRouting && routingKeys.has(key)) continue;
    settings[key] = value;
  }
  return JSON.stringify(
    {
      schema: backupSchema,
      version: 1,
      settings,
    },
    null,
    2,
  );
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
  const record = data as {schema?: unknown; version?: unknown; settings?: unknown};
  if (record.schema !== backupSchema || record.version !== 1)
    return {error: 'Unsupported backup schema or version.'};
  if (!record.settings || typeof record.settings !== 'object' || Array.isArray(record.settings))
    return {error: 'Backup file is missing settings.'};
  const settings: Record<string, unknown> = {};
  const personal: Record<string, unknown> = {};
  const routing: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record.settings as Record<string, unknown>)) {
    if (skippedKeys.has(key)) continue;
    if (personalKeys.has(key)) personal[key] = value;
    else if (routingKeys.has(key)) routing[key] = value;
    else settings[key] = value;
  }
  return {schema: backupSchema, version: 1, settings, personal, routing};
}
