import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Container, Eye, EyeOff, Loader2, PlugZap } from 'lucide-react';
import type { SecurityConfig } from '../shared/types';

const api = window.api;
const message = (error: any) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');

type Props = { running: boolean; deploying: boolean; deploymentRevision: number; onDeploy: () => void; notice: (message: string, error?: boolean) => void };

export function SecurityConfigPage({ running, deploying, deploymentRevision, onDeploy, notice }: Props) {
  const service = 'MobSF';
  const [config, setConfig] = useState<SecurityConfig>({ baseUrl: 'http://127.0.0.1:18000', apiKey: '' });
  const [saved, setSaved] = useState<SecurityConfig>();
  const [credentialWarning, setCredentialWarning] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [reply, setReply] = useState('');
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void api.securityState().then(state => {
      if (cancelled) return;
      setShowKey(false); setReply('');
      setConfig(state.config); setSaved(state.config); setCredentialWarning(state.credentialWarning || '');
    }).catch(cause => { if (!cancelled) setError(message(cause)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [deploymentRevision]);
  async function attempt(id: string, action: () => Promise<void>) {
    setBusy(id); setError('');
    try { await action(); } catch (cause) { if (alive.current) setError(message(cause)); }
    finally { if (alive.current) setBusy(''); }
  }
  function update(key: keyof SecurityConfig, value: string) {
    setConfig(previous => ({ ...previous, [key]: value })); setReply('');
  }
  async function configure() {
    setReply('');
    const next = await api.securitySaveConfig(config);
    if (!alive.current) return;
    setConfig(next); setSaved(next); setShowKey(false); setCredentialWarning('');
    const result = await api.securityTest(next);
    if (alive.current) { setReply(result); notice(result); }
  }
  function deploy() { setError(''); setReply(''); onDeploy(); }
  const dirty = saved && (config.baseUrl !== saved.baseUrl || config.apiKey !== saved.apiKey);
  const disabled = loading || !!busy || running || deploying;
  return <>
    <div className="page-heading"><div><div className="eyebrow">项目设置</div><h1>{service} 连接配置</h1><p>通过 Docker 部署本机服务，或填写公司服务的地址和 API Key。</p></div><button className="button" disabled={disabled} onClick={deploy}>{deploying ? <Loader2 size={16} className="spin"/> : <Container size={16}/>}部署环境</button></div>
    <section className="config-card security-settings-card" aria-busy={loading}>
      <header><PlugZap size={21}/><div><h2>服务连接</h2><p>保存服务地址和 API Key，并验证连接</p></div></header>
      <fieldset disabled={disabled}>
        <div className="performance-fields">
          <label className="field">服务地址<input aria-label={`${service} 服务地址`} value={config.baseUrl} placeholder="http://127.0.0.1:18000" onChange={event => update('baseUrl', event.target.value)}/></label>
          <label className="field">API Key<div className="security-key"><input aria-label={`${service} API Key`} type={showKey ? 'text' : 'password'} value={config.apiKey} autoComplete="off" onChange={event => update('apiKey', event.target.value)}/><button className="icon-button" aria-label={`${showKey ? '隐藏' : '显示'} ${service} API Key`} aria-pressed={showKey} onClick={() => setShowKey(value => !value)}>{showKey ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div></label>
        </div>
      </fieldset>
      {credentialWarning && <div className="error-banner" role="alert">{credentialWarning}</div>}
      {error && <div className="error-banner" role="alert">{error}</div>}
      {running && <p className="security-hint">安全扫描进行中，结束后可修改连接配置。</p>}
      {deploying && <p className="security-hint" role="status">正在部署本机 {service}。首次部署需要下载镜像，请保持 Docker Desktop 运行。</p>}
      {dirty && <p className="security-hint">连接配置有修改，请保存并测试连接。</p>}
      {reply && <div className="connection-reply" role="status"><CheckCircle2 size={16}/><span>{reply}</span></div>}
      <footer className="security-connect-footer"><p>APK 将上传至此服务分析。连接凭据加密保存在本机，扫描报告保留在本机。<button className="text-link" disabled={!!busy} onClick={() => void attempt('help', api.securitySetupHelp)}>部署说明</button></p><button className="button primary" disabled={disabled || !saved} onClick={() => void attempt('save', configure)}>{busy === 'save' ? <Loader2 size={15} className="spin"/> : <PlugZap size={15}/>}保存并测试连接</button></footer>
    </section>
  </>;
}
