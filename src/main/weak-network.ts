import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { adbCommand } from './adb';
import type { WeakNetworkDevice, WeakNetworkProfile } from '../shared/weak-network';

const leaseSeconds = 20;
const prefix = 'ANDROIDER_WEAK_';

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

function firewallPlan(device: string, adbPort: number, profile: WeakNetworkProfile) {
  const id = `awn${randomBytes(4).toString('hex')}`;
  const directions = [
    { side: 'i', chain: 'INPUT', adapter: '-i', port: '--dport', kbps: profile.downKbps },
    { side: 'o', chain: 'OUTPUT', adapter: '-o', port: '--sport', kbps: profile.upKbps }
  ];
  return ['iptables', 'ip6tables'].flatMap(table => directions.map(direction => {
    const family = table === 'iptables' ? '4' : '6';
    const chain = `${id}${family}${direction.side}`;
    const filter = `${table} -w 1`;
    const jump = `${direction.chain} ${direction.adapter} ${quote(device)} -j ${chain}`;
    const rules = [
      `-p tcp ${direction.port} ${adbPort} -j RETURN`,
      family === '4' ? '-p udp --sport 67:68 --dport 67:68 -j RETURN' : '-p ipv6-icmp -j RETURN',
      ...(family === '6' ? ['-p udp --sport 546:547 --dport 546:547 -j RETURN'] : []),
      ...(profile.lossPercent ? [`-m statistic --mode random --probability ${(profile.lossPercent / 100).toFixed(2)} -j DROP`] : []),
      `-m hashlimit --hashlimit-above ${direction.kbps * 125}b/s --hashlimit-name ${chain} -j DROP`
    ];
    return {
      chain,
      setup: [`${filter} -N ${chain}`, `owned_${chain}=1`, ...rules.map(rule => `${filter} -A ${chain} ${rule}`), `${filter} -I ${jump}`],
      verify: [`${filter} -C ${jump}`, ...rules.map(rule => `${filter} -C ${chain} ${rule}`)],
      clean: [`if [ "${'$'}{owned_${chain}:-0}" = 1 ]; then`,
        '  changed=1',
        `  ${filter} -D ${jump} 2>/dev/null`,
        `  ${filter} -F ${chain} && ${filter} -X ${chain}`,
        `  if ! rules=$(${filter} -S) || printf '%s\\n' "$rules" | grep -Fq ' ${chain}'; then clean=0; fi`,
        'fi']
    };
  }));
}

function networkScript(plan: ReturnType<typeof firewallPlan>) {
  return `export LC_ALL=C
cleanup() {
  trap - EXIT
  trap '' HUP INT TERM
  set +e
  changed=0
  clean=1
  ${plan.flatMap(item => item.clean).join('\n')}
  if [ "$changed" = 0 ]; then
    echo ${prefix}UNTOUCHED
  elif [ "$clean" = 1 ]; then
    echo ${prefix}RESTORED
  else
    echo ${prefix}RESTORE_UNVERIFIED
  fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
set -e
${plan.flatMap(item => item.setup).join('\n')}
echo ${prefix}READY
while IFS= read -r -t ${leaseSeconds} line; do
  [ "$line" = keepalive ] || break
done`;
}

async function interfaceFor(adbPath: string, id: string) {
  const shell = (command: string) => adbCommand(adbPath, ['-s', id, 'shell', command], 5000);
  const routes = await shell('ip -4 route show table all && ip -6 route show table all');
  const interfaces = new Set([...routes.matchAll(/^default\s.*?\bdev ([\w.-]{1,15})(?=\s|$)/gm)].map(match => match[1]));
  if (interfaces.size !== 1) throw new Error('无法确定唯一的默认网卡，请检查实例网络连接及 VPN 设置。');
  const device = [...interfaces][0];
  const port = (await shell('getprop service.adb.tcp.port; getprop persist.adb.tcp.port')).split(/\r?\n/).map(Number).find(p => Number.isInteger(p) && p > 0 && p <= 65535) || 5555;
  const mode = await shell(`if [ "$(id -u)" = 0 ]; then echo direct;
elif command -v su >/dev/null && [ "$(su 0 id -u 2>/dev/null)" = 0 ]; then echo su0;
elif command -v su >/dev/null && [ "$(su -c 'id -u' 2>/dev/null)" = 0 ]; then echo suc; fi`);
  if (!['direct', 'su0', 'suc'].includes(mode.trim())) throw new Error('实例未授权 Root。请在 MuMu 实例设置中启用 Root，并重启该实例后重试。');
  return { device, port, mode: mode.trim() };
}

export async function openWeakNetwork(adbPath: string, state: WeakNetworkDevice, profile: WeakNetworkProfile, isCancelled = () => false) {
  const { device, port, mode } = await interfaceFor(adbPath, state.id);
  if (isCancelled()) throw new Error('已停止应用弱网配置。');
  state.networkInterface = device;
  const plan = firewallPlan(device, port, profile);
  const privileged = (script: string) => {
    const shell = `sh -c ${quote(script)}`;
    return mode === 'direct' ? shell : mode === 'su0' ? `su 0 ${shell}` : `su -c ${quote(shell)}`;
  };
  const child = spawn(adbPath, ['-s', state.id, 'shell', '-T', privileged(networkScript(plan))], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout });
  let ready = false;
  let closed = false;
  let detail = '';
  let restoration: WeakNetworkDevice['restoration'] = 'pending';
  const collect = (text: string) => { detail = (detail + ' ' + text.trim()).trim().slice(-700); };
  child.stdin.on('error', error => collect(error.message));
  child.stderr.on('data', chunk => collect(String(chunk)));
  const ended = new Promise<void>(resolve => {
    child.on('error', error => collect(error.message));
    child.once('close', () => { closed = true; lines.close(); resolve(); });
  });
  let readySignal: () => void;
  const started = new Promise<void>(resolve => { readySignal = resolve; });
  lines.on('line', line => {
    switch (line.trim()) {
      case prefix + 'READY': ready = true; readySignal(); break;
      case prefix + 'UNTOUCHED': restoration = 'not-needed'; break;
      case prefix + 'RESTORED': restoration = 'restored'; break;
      case prefix + 'RESTORE_UNVERIFIED': restoration = 'unverified'; break;
      default: collect(line);
    }
  });
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  async function close() {
    clearInterval(heartbeat);
    if (!closed) {
      child.stdin.end('stop\n');
      await Promise.race([ended, delay(6500, undefined, { ref: false })]);
      if (!closed) {
        child.unref();
        child.stdout.destroy();
        child.stderr.destroy();
      }
    }
    state.restoration = restoration === 'pending' ? 'unverified' : restoration;
    if (state.restoration === 'unverified') {
      state.restorationDetail = detail || `未收到恢复确认。实例内租约会在失去连接后约 ${leaseSeconds} 秒自动到期。`;
    }
  }
  try {
    state.restoration = 'pending';
    await Promise.race([started, ended, delay(8500, undefined, { ref: false })]);
    if (!ready || closed) throw new Error(detail || '实例未能建立限流会话。请检查 Root 权限和内核限流支持。');
    heartbeat = setInterval(() => { if (!closed) child.stdin.write('keepalive\n'); }, 3000);
    return {
      verify: async () => {
        if (closed) throw new Error('实例内的弱网会话已中断。');
        const checks = ['set -e', 'ip -4 route show table all', 'ip -6 route show table all', ...plan.flatMap(item => item.verify)];
        const output = await adbCommand(adbPath, ['-s', state.id, 'shell', privileged(checks.join('\n'))], 5000);
        const routes = [...output.matchAll(/^default\s.*?\bdev ([\w.-]{1,15})(?=\s|$)/gm)];
        if (!routes.length || routes.some(match => match[1] !== device)) throw new Error('实例的默认网卡已变化。');
      },
      close
    };
  } catch (error) {
    await close();
    throw error;
  }
}
