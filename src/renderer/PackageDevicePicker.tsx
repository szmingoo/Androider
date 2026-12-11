import React, { useState } from 'react';
import { Check, Loader2, MonitorSmartphone, RefreshCw } from 'lucide-react';
import { selectedDeviceIds } from '../shared/devices';
import type { Device } from '../shared/types';

export interface PackagePageProps {
  devices: Device[];
  preferredDevices: string[];
  devicesBusy: boolean;
  refreshDevices: () => Promise<void>;
  notice: (message: string, error?: boolean) => void;
}

export function usePackageDevices({ devices, preferredDevices }: PackagePageProps) {
  const [choice, setChoice] = useState<string[]>();
  const online = devices.filter(device => device.state === 'device');
  const preferred = selectedDeviceIds(online, preferredDevices);
  const targets = selectedDeviceIds(online, choice ?? (preferred.length ? preferred : online.length === 1 ? [online[0].id] : []));
  return { online, targets, setTargets: setChoice };
}

export function PackageDevicePicker({ online, targets, setTargets, busy, devicesBusy, refreshDevices }: ReturnType<typeof usePackageDevices> & {
  busy: boolean;
  devicesBusy: boolean;
  refreshDevices: () => Promise<void>;
}) {
  return <section className="config-card installation-device">
    <header><div><h2 id="installation-devices">可用 MuMu 实例</h2><p>已选 {targets.length} 台</p></div>
      <button className="button" disabled={busy || devicesBusy} onClick={() => void refreshDevices()}>
        {devicesBusy ? <Loader2 size={15} className="spin"/> : <RefreshCw size={15}/>}刷新实例
      </button></header>
    <fieldset className="installation-targets" aria-labelledby="installation-devices" disabled={busy}>
      {!online.length && <p className="device-empty" title="ADB 未就绪">没有在线的 MuMu 实例</p>}
      {online.map(device => {
        const checked = targets.includes(device.id);
        return <label key={device.id} className={`installation-target ${checked ? 'selected' : ''}`}>
          <span className="device-icon"><MonitorSmartphone size={21}/></span>
          <span className="installation-target-name"><strong>{device.label}</strong><code>{device.id}</code></span>
          <input type="checkbox" checked={checked} aria-label={`${device.label} · ${device.id}`} onChange={event => {
            setTargets(event.target.checked ? [...targets, device.id] : targets.filter(id => id !== device.id));
          }}/>
          <span className="installation-check" aria-hidden="true">{checked && <Check size={15}/>}</span>
        </label>;
      })}
    </fieldset>
  </section>;
}
