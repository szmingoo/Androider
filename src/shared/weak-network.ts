export const weakNetworkProfiles = {
  constrained: { label: '带宽受限', downKbps: 2048, upKbps: 512, lossPercent: 0 },
  unstable: { label: '限速与丢包', downKbps: 1024, upKbps: 256, lossPercent: 3 },
  severe: { label: '极弱网络', downKbps: 256, upKbps: 128, lossPercent: 8 }
} as const;

export type WeakNetworkProfileId = keyof typeof weakNetworkProfiles;
export type WeakNetworkProfile = typeof weakNetworkProfiles[WeakNetworkProfileId];

export interface WeakNetworkDevice {
  id: string;
  label: string;
  networkInterface?: string;
  setup: 'pending' | 'applying' | 'applied' | 'failed' | 'skipped';
  restoration: 'not-needed' | 'pending' | 'restored' | 'unverified';
  detail?: string;
  restorationDetail?: string;
}

export interface WeakNetworkRun {
  profile: WeakNetworkProfile;
  packageName: string;
  devices: WeakNetworkDevice[];
}

export const weakNetworkSetupLabels = {
  pending: '等待应用', applying: '正在限流', applied: '限流已生效', failed: '限流失败', skipped: '未执行'
} as const;
export const weakNetworkRestorationLabels = {
  'not-needed': '无需恢复', pending: '等待恢复', restored: '已核实恢复', unverified: '待核实恢复'
} as const;

export const weakNetworkScope = '在默认网卡上分别限制 IPv4 和 IPv6 的上传和下载，超速流量会被丢弃。ADB 控制连接、回环流量和网络维护报文不受限。';

export function weakNetworkProfileLabel(profile: WeakNetworkProfile) {
  return `下载 ${profile.downKbps} kbps · 上传 ${profile.upKbps} kbps · 双向随机丢包 ${profile.lossPercent}%`;
}
