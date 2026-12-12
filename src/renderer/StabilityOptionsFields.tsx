import React, { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { FileCode2, X } from 'lucide-react';
import { explorationStillEvents, validOptionalExplorationLogin } from '../shared/exploration';
import type { SavedStabilityScript, StabilityOptions } from '../shared/types';

type SetOptions = Dispatch<SetStateAction<StabilityOptions>>;
const api = window.api;
const integer = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;
const validPackage = (name: string) => /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(name);

export function formOptions(previous?: Partial<StabilityOptions>): StabilityOptions {
  const bounded = (key: 'minutes' | 'throttleMs' | 'maxEvents', min: number, max: number, fallback: number) => {
    const value = Number(previous?.[key]);
    return integer(value, min, max) ? value : fallback;
  };
  return {
    ...previous,
    minutes: bounded('minutes', 0, 1440, 20),
    throttleMs: bounded('throttleMs', 50, 10000, 300),
    maxEvents: bounded('maxEvents', 0, 10000000, 0),
    figmaLink: typeof previous?.figmaLink === 'string' ? previous.figmaLink : undefined,
    login: undefined,
    monitorPerformance: false,
    takeScreenshots: previous?.takeScreenshots === true
  };
}

export function validStabilityForm(options: StabilityOptions) {
  return integer(options.minutes, 0, 1440) && integer(options.throttleMs, 50, 10000) && integer(options.maxEvents, 0, 10000000);
}

export function useStabilityRules(packageName: string, editable: boolean, setOptions: SetOptions, onError: (message: string) => void, notice: (message: string) => void) {
  const revision = useRef(0);
  const [scriptBusy, setBusy] = useState(false);
  const [loadedPackage, setLoadedPackage] = useState('');
  const [savedScripts, setSavedScripts] = useState<SavedStabilityScript[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const errorText = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': Error: /, '');

  useEffect(() => {
    if (!editable) return;
    const current = ++revision.current;
    setOptions(({ script, ...rest }) => rest); setSelectedId('');
    if (!validPackage(packageName)) { setLoadedPackage(packageName); setBusy(false); return; }
    setBusy(true);
    void api.stabilitySavedScript(packageName).then(async script => ({ script, scripts: await api.stabilityScripts() })).then(({ script, scripts }) => {
      if (current !== revision.current) return;
      setOptions(({ script: old, ...rest }) => script ? { ...rest, script } : rest);
      setSavedScripts(scripts);
    }).catch(error => { if (current === revision.current) onError(errorText(error)); })
      .finally(() => { if (current === revision.current) { setLoadedPackage(packageName); setBusy(false); } });
    return () => { revision.current++; };
  }, [packageName, editable, setOptions, onError]);

  async function change(action: 'import' | 'apply' | 'remove') {
    const current = ++revision.current;
    setBusy(true); onError('');
    try {
      if (action === 'remove') {
        await api.stabilityRemoveScript(packageName);
        if (current === revision.current) setOptions(({ script, ...rest }) => rest);
        return;
      }
      const script = action === 'import' ? await api.stabilityScript(packageName) : await api.stabilityApplyScript(packageName, selectedId);
      if (!script || current !== revision.current) return;
      setOptions(previous => ({ ...previous, script }));
      if (action === 'import') {
        setSelectedId('');
        const scripts = await api.stabilityScripts();
        if (current !== revision.current) return;
        setSavedScripts(scripts);
      }
      notice(action === 'import' ? '已导入脚本并设为此应用的默认脚本' : '已应用所选脚本，下次选择此应用时自动加载');
    } catch (error) { if (current === revision.current) onError(errorText(error)); }
    finally { if (current === revision.current) setBusy(false); }
  }
  return { scriptBusy: editable && (scriptBusy || validPackage(packageName) && loadedPackage !== packageName), canUseScript: validPackage(packageName), savedScripts, selectedId, setSelectedId, change };
}

export function StabilityOptionsFields({ showScreenshots = true, showLogin = false, timedStability = false, options, setOptions, rules }: {
  showScreenshots?: boolean; showLogin?: boolean; timedStability?: boolean; options: StabilityOptions; setOptions: SetOptions; rules: ReturnType<typeof useStabilityRules>;
}) {
  const { scriptBusy, canUseScript, savedScripts, selectedId, setSelectedId, change } = rules;
  const time = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false });
  const durationLabel = timedStability ? '运行时间（分钟）' : '测试时长（分钟）';
  return <>
    <div className="stability-options">
      <label className="field">{durationLabel}<input aria-label={timedStability ? durationLabel : '测试时长'} type="number" min={timedStability ? 1 : 0} max={1440} value={options.minutes} onChange={event => setOptions(previous => ({ ...previous, minutes: Number(event.target.value) }))}/>{!timedStability && <small>0 表示不限制时长</small>}</label>
      <label className="field">操作间隔（毫秒）<input aria-label="操作间隔" type="number" min={50} max={10000} value={options.throttleMs} onChange={event => setOptions(previous => ({ ...previous, throttleMs: Number(event.target.value) }))}/></label>
      <label className="field">探索事件上限<input aria-label="探索事件上限" type="number" min={0} max={10000000} value={options.maxEvents} onChange={event => setOptions(previous => ({ ...previous, maxEvents: Number(event.target.value) }))}/><small>0 表示不限制事件数</small></label>
    </div>
    <label className="field">Figma 链接 <span className="field-helper">可选</span>
      <input aria-label="Figma 链接" type="url" maxLength={2000} value={options.figmaLink || ''} placeholder="粘贴 Figma 文件夹、文件或画板链接" onChange={event => setOptions(previous => ({ ...previous, figmaLink: event.target.value }))}/>
      <small>{options.figmaLink?.trim() ? '导入可见画板并匹配设备截图。全部确认覆盖后自动结束，仍可设置时长或事件上限。' : timedStability ? '留空时达到设定时长或探索事件上限后结束。' : `留空时连续 ${explorationStillEvents} 个事件未发现新的页面或弹窗结构，或先达到时长／事件上限时结束。`}</small>
    </label>
    {showLogin && <div className="exploration-login">
      <div className="exploration-login-head"><strong>自动登录 <span className="field-helper">可选</span></strong>
        <p>两项都留空时直接开始探索。两项都填写时，发现登录页会先尝试登录。凭据仅供本次运行使用。</p>
      </div>
      <div className="stability-options">
        <label className="field">账号<input aria-label="自动登录账号" type="text" autoComplete="off" value={options.login?.username || ''} placeholder="测试账号 / 用户名 / 手机号" onChange={event => setOptions(previous => ({ ...previous, login: { username: event.target.value, password: previous.login?.password || '' } }))}/></label>
        <label className="field">密码<input aria-label="自动登录密码" type="password" autoComplete="off" value={options.login?.password || ''} placeholder="测试账号密码" onChange={event => setOptions(previous => ({ ...previous, login: { username: previous.login?.username || '', password: event.target.value } }))}/></label>
      </div>
      {!validOptionalExplorationLogin(options.login) && <small className="error-text" role="status">自动登录的账号和密码请同时填写，或全部留空。</small>}
    </div>}
    <div className="stability-rule-row"><div><strong>业务规则（可选）</strong><p>{options.script ? <span aria-label="当前规则脚本">{options.script.name}</span> : '可导入 Kea2 规则脚本，在探索过程中引导操作并检查业务断言。'}</p></div><button type="button" className="button" disabled={scriptBusy || !canUseScript} onClick={() => void change('import')}><FileCode2 size={14}/>导入规则脚本</button>{options.script && <button type="button" className="icon-button" disabled={scriptBusy} aria-label="移除规则脚本" onClick={() => void change('remove')}><X size={16}/></button>}</div>
    <div className="stability-script-picker"><label className="field"><select aria-label="已保存规则脚本" value={selectedId} disabled={scriptBusy || !savedScripts.length} onChange={event => setSelectedId(event.target.value)}><option value="">{savedScripts.length ? '选择要应用的规则脚本' : '暂无已保存脚本，请先导入'}</option>{savedScripts.map(script => <option key={script.id} value={script.id}>{script.name} · 来源 {script.packageName} · {time(script.importedAt)}</option>)}</select></label><button type="button" className="button" disabled={scriptBusy || !selectedId || !canUseScript} onClick={() => void change('apply')}>应用脚本</button></div>
    <p className="stability-script-hint">可选择其他应用或之前导入的脚本。应用后作为当前 APK 的默认脚本，请确保脚本适用于目标应用。</p>
    {showScreenshots && <><label className="check-label stability-performance-check"><input aria-label="逐步截图" type="checkbox" checked={options.takeScreenshots ?? false} onChange={event => setOptions(previous => ({ ...previous, takeScreenshots: event.target.checked }))}/>开启逐步截图（成功操作也保留）</label></>}
  </>;
}
