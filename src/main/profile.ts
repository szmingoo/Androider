import fs from 'node:fs';
import path from 'node:path';

/** Bind Chromium's encryption key and browser storage to the same data folder. */
export function prepareRuntimeProfile(dataPath: string, legacyUserData: string, fallbackProfiles: string[] = []) {
  const runtime = path.join(dataPath, 'runtime');
  fs.mkdirSync(runtime, { recursive: true });
  const localState = path.join(runtime, 'Local State');
  if (!fs.existsSync(localState)) {
    for (const profile of [legacyUserData, ...fallbackProfiles]) {
      for (const candidate of [path.join(profile, 'runtime', 'Local State'), path.join(profile, 'Local State')]) {
        try {
          const legacy = JSON.parse(fs.readFileSync(candidate, 'utf8'));
          if (legacy.os_crypt) { fs.writeFileSync(localState, JSON.stringify({ os_crypt: legacy.os_crypt }), { flag: 'wx' }); return runtime; }
        } catch { /* Continue to another source, or let Electron create a fresh key. */ }
      }
    }
  }
  return runtime;
}
