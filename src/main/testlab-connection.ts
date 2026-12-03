import type { Device } from '../shared/types';
import { adbCommand, isLocalAdbTransport } from './adb';

const testLabPort = 'tcp:8765';

export async function restoreTestLabForwarding(adbPath: string, devices: Device[]) {
  const candidates = await Promise.all(devices.filter(device => device.state === 'device' && isLocalAdbTransport(device.id)).map(async device => {
    const command = (args: string[]) => adbCommand(adbPath, ['-s', device.id, ...args], 2000);
    try {
      const mappings = await command(['reverse', '--list']);
      if (mappings.split(/\r?\n/).some(line => line.trim().split(/\s+/).at(-2) === testLabPort)) return;
      const installed = await command(['shell', 'pm', 'path', 'com.androider.testlab']);
      if (/^package:/m.test(installed)) return command;
    } catch { /* ADB may drop before the emulator completes booting. */ }
  }));
  if (!candidates.some(Boolean)) return;

  try {
    const response = await fetch('http://127.0.0.1:8765/openapi.json', { redirect: 'error', signal: AbortSignal.timeout(1500) });
    if (!response.ok || (await response.json())?.info?.title !== 'Androider TestLab API') return;
    await Promise.all(candidates.map(command => command?.(['reverse', '--no-rebind', testLabPort, testLabPort]).catch(() => undefined)));
  } catch { /* Retry when the local TestLab service is available. */ }
}
