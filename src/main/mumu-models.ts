import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findDevice } from '../shared/devices';
import type { Device } from '../shared/types';
import { findMumuManager } from './mumu-ports';

const exec = promisify(execFile);
const commandOptions = { encoding: 'utf8', windowsHide: true, timeout: 3000, maxBuffer: 1024 * 1024 } as const;
type Instance = { adb_host_ip?: string; adb_port?: number };
type PhoneModel = { phone_brand?: string; phone_model?: string; phone_miit?: string };

export function labelMumuDevices(devices: Device[], instances: Record<string, Instance>, settings: Record<string, PhoneModel>) {
  const labels = new Map<string, string>();
  for (const [index, instance] of Object.entries(instances)) {
    if (!/^\d+$/.test(index) || !instance || !settings[index]) continue;
    const port = Number(instance.adb_port ?? (16384 + 32 * Number(index)));
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const host = instance.adb_host_ip === '::1' || instance.adb_host_ip === '[::1]' ? '[::1]' : '127.0.0.1';
    const device = findDevice(devices, `${host}:${port}`);
    if (!device) continue;
    const model = settings[index];
    const brand = typeof model.phone_brand === 'string' ? model.phone_brand.trim() : '';
    const name = typeof model.phone_model === 'string' ? model.phone_model.trim() : '';
    const code = typeof model.phone_miit === 'string' ? model.phone_miit.trim() : '';
    const title = [...new Set([brand, name].filter(Boolean))].join(' ');
    const label = [...new Set([title, code || (device.label === 'Android 设备' ? '' : device.label)].filter(Boolean))].join(' · ');
    if (label) labels.set(device.id, label);
  }
  return devices.map(device => {
    const label = labels.get(device.id);
    return label ? { ...device, label } : device;
  });
}

export async function withMumuModels(devices: Device[]): Promise<Device[]> {
  if (process.platform !== 'win32' || !devices.length) return devices;
  try {
    const manager = await findMumuManager();
    if (!manager) return devices;
    const [instances, settings] = await Promise.all([
      exec(manager, ['info', '--vmindex', 'all'], commandOptions),
      exec(manager, ['setting', '--vmindex', 'all', '--key', 'phone_brand', '--key', 'phone_model', '--key', 'phone_miit'], commandOptions)
    ]);
    return labelMumuDevices(devices, JSON.parse(instances.stdout), JSON.parse(settings.stdout));
  } catch { return devices; }
}
