import metadata from '../../metadata.json';

export const installedVersion = metadata['version-name'];
export const releasesUrl = metadata.url + '/releases/latest';
export const releaseApiUrl = 'https://api.github.com/repos/poggufanz/mirai/releases/latest';

// Only a stable, numeric version from the configured repository is displayable.
export function newerVersion(tag: string, installed = installedVersion) {
  const parsed = /^v(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(tag.trim());
  if (!parsed) throw new Error('Unrecognised release');
  const current = installed.split('.').map(Number);
  const available = parsed.slice(1).map(Number);
  for (let i = 0; i < available.length; i++) {
    if (available[i] !== current[i]) return available[i] > current[i] ? available.join('.') : null;
  }
  return null;
}
