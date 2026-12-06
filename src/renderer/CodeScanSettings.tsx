import { useEffect, useState } from 'react';
import { Container, Eye, EyeOff, GitBranch, Loader2, Plug, Save } from 'lucide-react';
import type { CodeScanEnvironment, GitLabState, OcrSettings } from '../shared/code-scan';
import { Modal } from './Modal';

const api = window.api;
export const scanError = (error: unknown) => String((error as Error)?.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');

function useAction() {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  async function attempt(name: string, task: () => Promise<string | void>) {
    setBusy(name); setError(''); setResult('');
    try { setResult(await task() || ''); }
    catch (error) { setError(scanError(error)); }
    finally { setBusy(''); }
  }
  return { busy, error, result, setError, attempt };
}

export function GitLabSettingsPage() {
  const [saved, setSaved] = useState<GitLabState>();
  const [baseUrl, setBaseUrl] = useState('');
  const [projects, setProjects] = useState('');
  const [allowTokenProjects, setAllowTokenProjects] = useState(false);
  const [token, setToken] = useState('');
  const [revealedToken, setRevealedToken] = useState('');
  const [show, setShow] = useState(false);
  const [clear, setClear] = useState(false);
  const { busy, error, result, setError, attempt } = useAction();

  function apply(state: GitLabState) {
    setSaved(state); setBaseUrl(state.baseUrl); setProjects(state.projects.join('\n'));
    setAllowTokenProjects(state.allowTokenProjects); setToken(''); setRevealedToken(''); setShow(false);
  }
  useEffect(() => {
    let live = true;
    void api.gitlabState().then(state => { if (live) apply(state); }).catch(error => { if (live) setError(scanError(error)); });
    return () => { live = false; };
  }, [setError]);
  const sameHost = Boolean(saved?.baseUrl && saved.baseUrl === baseUrl.trim().replace(/\/$/, ''));
  const input = { baseUrl, projects: projects.split(/[\r\n,]+/).map(value => value.trim()).filter(Boolean), allowTokenProjects, token: token || undefined };

  return <>
    <div className="page-heading"><div><h1>GitLab 配置</h1><p>配置代码审查、安全检查和性能检查可读取的仓库。</p></div></div>
    <section className="config-card security-settings-card">
      <header><GitBranch size={21}/><div><h2>GitLab 连接</h2></div></header>
      <fieldset disabled={!saved || Boolean(busy)} className="performance-fields code-settings-fields">
        <label className="field">GitLab 实例地址<input type="url" value={baseUrl} placeholder="https://gitlab.example.com"
          onChange={event => { setBaseUrl(event.target.value); setShow(false); setRevealedToken(''); }}/></label>
        <label className="field">访问令牌<div className="security-key">
          <input aria-label="GitLab 访问令牌" type={show ? 'text' : 'password'} autoComplete="new-password"
            value={token || (show && sameHost ? revealedToken : '')} placeholder={sameHost && saved?.hasToken ? '••••••••••••' : '填写 GitLab 访问令牌'}
            onChange={event => { setToken(event.target.value); setRevealedToken(''); }}/>
          <button className="icon-button" type="button" aria-label={show ? '隐藏 GitLab 访问令牌' : '显示 GitLab 访问令牌'}
            aria-pressed={show} disabled={!token && !(sameHost && saved?.hasToken)} onClick={() => {
              if (show) { setShow(false); setRevealedToken(''); }
              else if (token) setShow(true);
              else void attempt('reveal', async () => { setRevealedToken(await api.gitlabToken()); setShow(true); });
            }}>{show ? <EyeOff size={16}/> : <Eye size={16}/>}</button>
        </div><small>令牌需要读取 GitLab API 和仓库的权限。</small></label>
        <label className="field code-settings-wide">项目范围<textarea rows={4} placeholder={'group/project\ngroup/subgroup/*'} value={projects}
          onChange={event => setProjects(event.target.value)}/><small>每行填写一个项目路径或群组范围。</small></label>
        <label className="code-settings-check code-settings-wide"><input type="checkbox" checked={allowTokenProjects}
          onChange={event => setAllowTokenProjects(event.target.checked)}/>允许令牌可访问的项目</label>
      </fieldset>
      {(error || saved?.warning) && <div className="error-banner" role="alert">{error || saved?.warning}</div>}
      {result && <div className="connection-reply" role="status">{result}</div>}
      <footer className="security-connect-footer">
        <button className="button" disabled={!saved?.hasToken || Boolean(busy)} onClick={() => setClear(true)}>清除已存令牌</button>
        <div className="button-group">
          <button className="button" disabled={!saved || Boolean(busy)} onClick={() => void attempt('test', async () => {
            const text = await api.gitlabTest(input);
            apply(await api.gitlabSave(input)); // 测试通过才落盘；失败时保留已保存的配置
            return text;
          })}><Plug size={15}/>测试连接</button>
          <button className="button primary" disabled={!saved || Boolean(busy)} onClick={() => void attempt('save', async () => {
            apply(await api.gitlabSave(input)); return 'GitLab 配置已保存。';
          })}><Save size={15}/>保存配置</button>
        </div>
      </footer>
    </section>
    {clear && <Modal title="清除 GitLab 访问令牌" onClose={() => setClear(false)} footer={<>
      <button className="button" onClick={() => setClear(false)}>取消</button>
      <button className="button primary" onClick={() => { setClear(false); void attempt('clear', async () => { apply(await api.gitlabClearToken()); return 'GitLab 访问令牌已清除。'; }); }}>清除</button>
    </>}><p>清除后，需要重新配置令牌才能启动新的扫描。</p></Modal>}
  </>;
}

export function OcrSettingsPage() {
  const [config, setConfig] = useState<OcrSettings>();
  const [status, setStatus] = useState<CodeScanEnvironment>();
  const [showToken, setShowToken] = useState(false);
  const { busy, error, result, setError, attempt } = useAction();

  useEffect(() => {
    let live = true;
    void api.ocrState().then(value => { if (live) setConfig(value); }).catch(error => { if (live) setError(scanError(error)); });
    void api.codeScanEnvironment().then(value => { if (live) setStatus(value); }).catch(error => { if (live) setError(scanError(error)); });
    return () => { live = false; };
  }, [setError]);

  useEffect(() => {
    if (!status?.deploying || busy) return;
    let live = true;
    const timer = window.setInterval(async () => {
      try {
        const next = await api.codeScanEnvironment();
        if (!live || next.deploying) return;
        const saved = await api.ocrState();
        if (live) { setConfig(saved); setStatus(next); }
      } catch (error) { if (live) setError(scanError(error)); }
    }, 4000);
    return () => { live = false; window.clearInterval(timer); };
  }, [status?.deploying, busy, setError]);

  async function apply(value: OcrSettings) {
    setConfig(value);
    setShowToken(false);
    setStatus(await api.codeScanEnvironment());
  }
  function update(change: Partial<OcrSettings>) { setConfig(current => current && { ...current, ...change }); }
  const disabled = !config || !!busy || status?.deploying;

  return <>
    <div className="page-heading"><div><h1>扫描服务配置</h1><p>部署或连接 HTTP 扫描服务，代码审查、安全检查和性能检查共用。</p></div>
      <button className="button" disabled={disabled} onClick={() => void attempt('deploy', async () => {
        const deployed = await api.codeScanDeployService();
        await apply(deployed);
        return 'HTTP 扫描服务已配置完成（含代码审查、安全检查和性能检查），服务地址和访问令牌已自动填写并保存，可分享给同事使用。';
      })}>{busy === 'deploy' ? <Loader2 className="spin" size={16}/> : <Container size={16}/>}部署本地环境</button>
    </div>
    <section className="config-card security-settings-card">
      <header><Container size={21}/><div><h2>运行环境</h2></div></header>
      {config && <fieldset disabled={disabled} className="performance-fields code-settings-fields">
        <label className="field">服务地址<input value={config.serviceUrl} placeholder="http://127.0.0.1:8090" onChange={event => update({ serviceUrl: event.target.value })}/></label>
        <label className="field">访问令牌 <span className="field-helper">可选</span><div className="security-key">
          <input aria-label="扫描服务访问令牌" type={showToken ? 'text' : 'password'} autoComplete="new-password"
            value={config.serviceToken} placeholder="部署本地环境后自动生成，或填写服务端令牌"
            onChange={event => update({ serviceToken: event.target.value })}/>
          <button className="icon-button" type="button" aria-label={showToken ? '隐藏访问令牌' : '显示访问令牌'}
            aria-pressed={showToken} disabled={!config.serviceToken} onClick={() => setShowToken(value => !value)}
          >{showToken ? <EyeOff size={16}/> : <Eye size={16}/>}</button>
        </div></label>
      </fieldset>}
      {(busy === 'deploy' || status?.deploying) && <p className="security-hint" role="status">正在部署本地扫描环境：构建 all-in-one 镜像并启动服务，首次可能需要数分钟下载依赖；完成后会自动填写服务地址和访问令牌。</p>}
      {(error || status?.ocrError) && <div className="error-banner" role="alert">{error || status?.ocrError}</div>}
      {result && <div className="connection-reply" role="status">{result}</div>}
      <footer className="security-connect-footer">
        <p>「部署本地环境」会在本机构建并启动 HTTP 扫描服务，一个服务同时提供代码审查、安全检查和性能检查。配置完成后服务地址和访问令牌会自动填写并保存。三种检查共用「模型配置」中的文本模型，服务端需能访问该模型地址。</p>
        <div className="button-group">
          <button className="button" disabled={disabled} onClick={() => config && void attempt('test', async () => {
            const text = await api.ocrTest(config);
            await apply(await api.ocrSave(config)); // 测试通过才落盘；失败时保留已保存的配置
            return text;
          })}><Plug size={15}/>测试连接</button>
          <button className="button primary" disabled={disabled} onClick={() => config && void attempt('save', async () => {
            await apply(await api.ocrSave(config)); return 'OCR 配置已保存。';
          })}><Save size={15}/>保存配置</button>
        </div>
      </footer>
    </section>
  </>;
}
