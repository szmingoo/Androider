import { useEffect, useState } from 'react';
import { Container, Eye, EyeOff, FileKey2, GitBranch, Loader2, Plug, Save, X } from 'lucide-react';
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
          <button className="button" disabled={!saved || Boolean(busy)} onClick={() => void attempt('test', () => api.gitlabTest(input))}><Plug size={15}/>测试连接</button>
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
  const [contexts, setContexts] = useState<string[]>([]);
  const { busy, error, result, setError, attempt } = useAction();

  useEffect(() => {
    let live = true;
    void api.ocrState().then(value => { if (live) setConfig(value); }).catch(error => { if (live) setError(scanError(error)); });
    void api.codeScanEnvironment().then(value => { if (live) setStatus(value); }).catch(error => { if (live) setError(scanError(error)); });
    return () => { live = false; };
  }, [setError]);

  const location = config?.location;
  useEffect(() => {
    if (location !== 'remote') return;
    let live = true;
    void api.ocrContexts().then(list => { if (live) setContexts(list); }).catch(() => undefined);
    return () => { live = false; };
  }, [location]);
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
    setStatus(await api.codeScanEnvironment());
  }
  function update(change: Partial<OcrSettings>) { setConfig(current => current && { ...current, ...change }); }
  const disabled = !config || !!busy || status?.deploying;

  return <>
    <div className="page-heading"><div><h1>扫描服务配置</h1><p>连接代码审查、安全检查和性能检查共用的扫描服务。</p></div>
      <button className="button" disabled={disabled} onClick={() => void attempt('deploy', async () => {
        const deployed = await api.codeScanDeployService();
        await apply(deployed);
        return '扫描环境已在本机部署，服务地址与访问令牌已自动填写并保存，可分享给同事使用。';
      })}>{busy === 'deploy' ? <Loader2 className="spin" size={16}/> : <Container size={16}/>}部署环境</button>
    </div>
    <section className="config-card security-settings-card">
      <header><Container size={21}/><div><h2>运行环境</h2></div></header>
      {config && <fieldset disabled={disabled} className="performance-fields code-settings-fields">
        <label className="field">部署位置<select value={config.location} onChange={event => update({ location: event.target.value as OcrSettings['location'], image: '' })}>
          <option value="local">本地 Docker</option><option value="remote">非本地 Docker</option><option value="service">HTTP 服务</option>
        </select></label>
        {config.location === 'service' ? <>
          <label className="field">服务地址<input value={config.serviceUrl} placeholder="http://127.0.0.1:8090" onChange={event => update({ serviceUrl: event.target.value })}/><small>点「部署环境」会自动填写；同事改为你的 IP（如 http://192.168.53.1:8090）即可共用。</small></label>
          <label className="field">访问令牌 <span className="field-helper">可选</span><input type="password" value={config.serviceToken} placeholder="部署环境后自动生成，或填写服务端令牌" onChange={event => update({ serviceToken: event.target.value })}/></label>
        </> : <>
        <label className="field">OCR 镜像<input value={config.image} placeholder="留空时自动识别兼容镜像" onChange={event => update({ image: event.target.value })}/></label>
        {config.location === 'remote' && <>
          <label className="field">Docker Context<input list="ocr-docker-contexts" value={config.context} placeholder="例如 company-docker" onChange={event => update({ context: event.target.value, sshHost: '' })}/>
            <datalist id="ocr-docker-contexts">{contexts.map(name => <option key={name} value={name}/>)}</datalist></label>
          <label className="field">SSH 地址<input value={config.sshHost} placeholder="ssh://user@docker.example.com" onChange={event => update({ sshHost: event.target.value, context: '' })}/><small>Docker Context 和 SSH 地址任选一项。</small></label>
          <label className="field">SSH 私钥 <span className="field-helper">可选</span>
            <div className="input-with-button">
              <input readOnly aria-label="SSH 私钥文件" value={config.sshKeyPath ? config.sshKeyPath.split(/[\\/]/).pop() || '' : ''} placeholder="未选择私钥文件"/>
              <button type="button" className="button" aria-label="选择 SSH 私钥文件" disabled={disabled}
                onClick={() => void attempt('pick-key', async () => {
                  const file = await api.ocrPickSshKey();
                  if (file) { update({ sshKeyPath: file }); return `已选择私钥文件：${file.split(/[\\/]/).pop()}，请点击「保存配置」生效。`; }
                  return '';
                })}><FileKey2 size={16}/></button>
              {config.sshKeyPath && <button type="button" className="button" aria-label="清除 SSH 私钥" disabled={disabled} onClick={() => update({ sshKeyPath: '' })}><X size={16}/></button>}
            </div>
            <small>公司提供私钥时选这里；不填则使用 SSH 默认密钥。私钥文件保留在您的电脑上，应用只记录路径。</small>
          </label>
        </>}
        </>}
      </fieldset>}
      {(busy === 'deploy' || status?.deploying) && <p className="security-hint" role="status">正在部署扫描环境：构建 all-in-one 镜像并启动服务，首次可能需要数分钟下载依赖。</p>}
      {(error || status?.ocrError) && <div className="error-banner" role="alert">{error || status?.ocrError}</div>}
      {result && <div className="connection-reply" role="status">{result}</div>}
      <footer className="security-connect-footer">
        <p>{location === 'service' ? 'HTTP 服务模式下，代码审查/安全检查/性能检查共用该服务（同一镜像已含 OCR）。文本模型取自模型配置，服务端需能访问模型地址。'
          : location === 'remote' ? '非本地部署使用服务器上的 OCR 镜像及对应 Docker 权限，模型由服务器侧单独配置。'
          : '本地部署使用模型配置中的文本模型，完成后自动保存镜像和连接信息。'}</p>
        <div className="button-group">
          <button className="button" disabled={disabled} onClick={() => config && void attempt('test', () => api.ocrTest(config))}><Plug size={15}/>测试连接</button>
          <button className="button primary" disabled={disabled} onClick={() => config && void attempt('save', async () => {
            await apply(await api.ocrSave(config)); return 'OCR 配置已保存。';
          })}><Save size={15}/>保存配置</button>
        </div>
      </footer>
    </section>
  </>;
}
