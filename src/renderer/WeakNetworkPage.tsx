import React, { useEffect, useState } from 'react';
import { Download, Loader2, Play, Square } from 'lucide-react';
import type { InstalledApplication, Run, TestCase } from '../shared/types';
import {
  weakNetworkProfileLabel, weakNetworkProfiles, weakNetworkRestorationLabels, weakNetworkScope, weakNetworkSetupLabels,
  type WeakNetworkProfileId
} from '../shared/weak-network';
import { PackageDevicePicker, usePackageDevices, type PackagePageProps } from './PackageDevicePicker';
import { PackagePicker } from './PackagePicker';
import { RunProgressSummary, currentActivity } from './RunProgress';

const api = window.api;
const errorText = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': Error: /, '');
const runLabels = { running: '执行中', completed: '已完成', failed: '环境异常', cancelled: '已停止' };
const caseLabels = { pending: '等待中', running: '执行中', passed: '通过', failed: '失败', cancelled: '已停止', skipped: '未执行' };

interface Props extends PackagePageProps {
  cases: TestCase[];
  defaultPackage: string;
  run?: Run;
  runnerBusy: boolean;
  onStart: (ids: number[], devices: string[], packageName: string, profile: WeakNetworkProfileId) => Promise<void>;
}

export function WeakNetworkPage(props: Props) {
  const selection = usePackageDevices(props);
  const [profile, setProfile] = useState<WeakNetworkProfileId>('constrained');
  const [packageName, setPackageName] = useState(props.defaultPackage);
  const [ids, setIds] = useState<number[]>([]);
  const [search, setSearch] = useState('');
  const [appList, setAppList] = useState<{ id: string; apps: InstalledApplication[] }>();
  const [action, setAction] = useState<'start' | 'stop' | 'download'>();
  const [error, setError] = useState('');
  const firstDevice = selection.targets[0];
  const active = props.run?.status === 'running';
  const busy = !!action || active;
  const matches = props.cases.filter(testCase => `${testCase.id} ${testCase.name}`.toLowerCase().includes(search.trim().toLowerCase()));
  const selected = props.cases.filter(testCase => ids.includes(testCase.id)).map(testCase => testCase.id);
  const all = matches.length > 0 && matches.every(testCase => ids.includes(testCase.id));

  useEffect(() => {
    if (!firstDevice) return;
    let cancelled = false;
    void api.applications(firstDevice).then(apps => {
      if (!cancelled) setAppList({ id: firstDevice, apps });
    }).catch(() => { if (!cancelled) setAppList({ id: firstDevice, apps: [] }); });
    return () => { cancelled = true; };
  }, [firstDevice]);

  async function perform(next: NonNullable<typeof action>, operation: () => Promise<void>) {
    setAction(next);
    setError('');
    try { await operation(); }
    catch (error) { setError(errorText(error)); }
    finally { setAction(undefined); }
  }

  return <>
    <div className="page-heading"><div><h1>弱网测试</h1><p>在所选 MuMu 实例上应用弱网环境，再执行自动化用例。</p></div></div>
    <PackageDevicePicker {...selection} busy={busy} devicesBusy={props.devicesBusy} refreshDevices={props.refreshDevices}/>
    <section className="config-card weak-network-options">
      <header><div><h2>执行配置</h2><p>实例需要开启 Root。使用前请确认测试接口经过实例网卡。</p></div></header>
      <div className="weak-network-fields">
        <PackagePicker label="被测应用包名" value={packageName} onChange={setPackageName} disabled={busy} required clearable
          apps={appList?.id === firstDevice ? appList?.apps || [] : []} loading={!!firstDevice && appList?.id !== firstDevice}/>
        <label className="field">弱网环境
          <select value={profile} disabled={busy} onChange={event => setProfile(event.target.value as WeakNetworkProfileId)}>
            {Object.entries(weakNetworkProfiles).map(([id, option]) => <option key={id} value={id}>{option.label}</option>)}
          </select>
          <small>{weakNetworkProfileLabel(weakNetworkProfiles[profile])}</small>
        </label>
      </div>
      <p className="weak-network-note">{weakNetworkScope}</p>
      <fieldset className="weak-network-cases" disabled={busy}>
        <legend>自动化用例 · 已选 {selected.length} 条</legend>
        <label className="field">搜索用例<input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="用例编号或名称"/></label>
        {matches.length > 0 ? <>
          <label className="checkbox-label"><input type="checkbox" checked={all} onChange={event => {
            const visible = matches.map(testCase => testCase.id);
            setIds(event.target.checked ? [...new Set([...ids, ...visible])] : ids.filter(id => !visible.includes(id)));
          }}/>选择全部可见用例</label>
          <div className="weak-network-case-list">
            {matches.map(testCase => <label className="checkbox-label" key={testCase.id}>
              <input type="checkbox" checked={ids.includes(testCase.id)} onChange={event => {
                setIds(event.target.checked ? [...ids, testCase.id] : ids.filter(id => id !== testCase.id));
              }}/><span>#{testCase.id} · {testCase.name}</span>
            </label>)}
          </div>
        </> : <p className="weak-network-note">{props.cases.length ? '没有匹配的用例。' : '请先在「测试用例」中添加自动化用例。'}</p>}
      </fieldset>
      {error && <p className="error-banner" role="alert">{error}</p>}
      <footer>
        {active ? <button className="button danger" disabled={!!action} onClick={() => void perform('stop', () => api.stopRun())}>
          {action === 'stop' ? <Loader2 size={15} className="spin"/> : <Square size={15}/>}停止并恢复网络
        </button> : <button className="button primary" disabled={busy || props.runnerBusy || !selected.length || !selection.targets.length || !packageName.trim()}
          onClick={() => void perform('start', () => props.onStart(selected, selection.targets, packageName.trim(), profile))}>
          {action === 'start' ? <Loader2 size={15} className="spin"/> : <Play size={15}/>}开始弱网测试
        </button>}
      </footer>
    </section>
    {props.run?.weakNetwork && <WeakNetworkResult run={props.run} busy={!!action} onDownload={id => void perform('download', async () => {
      if (await api.exportWeakNetworkReport(id)) props.notice('弱网测试报告已保存。');
    })} onDetail={(id, device) => void perform('download', () => api.openReport(props.run!.id, id, device))}/>}
  </>;
}

function WeakNetworkResult({ run, busy, onDownload, onDetail }: {
  run: Run; busy: boolean; onDownload: (runId: string) => void; onDetail: (id: number, deviceId: string) => void;
}) {
  const network = run.weakNetwork!;
  return <section className="config-card weak-network-report" aria-label="弱网测试报告">
    <header>
      <div><h2>弱网测试报告</h2><p>{network.profile.label} · {weakNetworkProfileLabel(network.profile)}</p>
        <p>{network.packageName} · {new Date(run.startedAt).toLocaleString('zh-CN', { hour12: false })}</p></div>
      <button className="button" disabled={run.status === 'running' || busy} onClick={() => onDownload(run.id)}><Download size={15}/>下载报告</button>
    </header>
    <RunProgressSummary run={run} status={runLabels[run.status]}/>
    {run.error && <p className="error-banner" role="alert">{run.error}</p>}
    <div className="installation-table">
      <table aria-label="实例网络核验">
        <thead><tr><th>实例</th><th>网卡</th><th>限流</th><th>恢复</th></tr></thead>
        <tbody>{network.devices.map(device => <tr key={device.id}>
          <td>{device.label}<small>{device.id}</small></td><td>{device.networkInterface || '—'}</td>
          <td>{weakNetworkSetupLabels[device.setup]}{device.detail && <small>{device.detail}</small>}</td>
          <td>{weakNetworkRestorationLabels[device.restoration]}{device.restorationDetail && <small>{device.restorationDetail}</small>}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <div className="installation-table">
      <table aria-label="弱网用例结果">
        <thead><tr><th>用例</th><th>实例</th><th>结果</th><th>详情</th></tr></thead>
        <tbody>{run.results.map(result => <tr key={`${result.deviceId}:${result.id}`}>
          <td>#{result.id} · {result.name}</td><td>{network.devices.find(device => device.id === result.deviceId)?.label || result.deviceId}</td>
          <td>{caseLabels[result.status]}</td>
          <td>{result.status === 'running' ? currentActivity(result) : result.error}
            {result.report && run.status !== 'running' && <button className="text-link" disabled={busy} onClick={() => onDetail(result.id, result.deviceId)}>Midscene 报告</button>}
          </td>
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}
