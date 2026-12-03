import type { Device } from './types';

export function findDevice(devices: Device[], id: string): Device | undefined {
  const address = id.replace(/^localhost:/, '127.0.0.1:');
  return devices.find(device => [device.id, ...(device.aliases || [])].some(alias => alias.replace(/^localhost:/, '127.0.0.1:') === address));
}

export function selectedDeviceIds(devices: Device[], ids: string[]): string[] {
  return Array.from(new Set(ids.map(id => findDevice(devices, id)).filter(device => device?.state === 'device').map(device => device!.id)));
}
