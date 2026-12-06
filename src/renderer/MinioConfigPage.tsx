import React, { useEffect, useState } from 'react';
import { Container, Database, Eye, EyeOff, Loader2, Plug } from 'lucide-react';
import type { MinioConfig, MinioState } from '../shared/regression';

const api = window.api;
type MinioConnection = Omit<MinioConfig, 'secretKey'>;
const empty: MinioConnection = { endpoint: '', bucket: 'androider', prefix: 'regression', accessKey: '' };
const errorText = (error: unknown) => String((error as Error)?.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');

export function MinioConfigPage() {
  const [config, setConfig] = useState(empty);
  const [saved, setSaved] = useState<MinioState>();
  const [secretDraft, setSecretDraft] = useState<string>();
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  useEffect(() => {
    let cancelled = false;
    void api.minioState(true).then(state => {
      if (!cancelled) apply(state);
    }).catch(error => { if (!cancelled) setError(errorText(error)); });
    return () => { cancelled = true; };
  }, []);

  async function attempt(action: string, task: () => Promise<void>) {
    setError(''); setResult(''); setBusy(action);
    try { await task(); } catch (error) { setError(errorText(error)); }
    finally { setBusy(''); }
  }
  function apply(state: MinioState, status = '') {
    const { secretKey, ...connection } = state.config;
    setConfig(connection); setSaved(state); setSecretDraft(undefined); setShowKey(false); setResult(status);
  }
  function field(key: keyof MinioConnection, value: string) {
    if (key === 'endpoint' || key === 'accessKey') setShowKey(false);
    setResult(''); setConfig(previous => ({ ...previous, [key]: value }));
  }
  const sameKey = saved?.config.endpoint === config.endpoint && saved.config.accessKey === config.accessKey;
  const displayedSecret = secretDraft ?? (sameKey ? saved?.config.secretKey ?? '' : '');
  const connection = { ...config, secretKey: secretDraft ?? '' };
  const disabled = !saved || Boolean(busy);

  return <>
    <div className="page-heading"><div><h1>MinIO 连接配置</h1><p>部署本机存储，或连接公司 MinIO 服务。</p></div>
      <button className="button" disabled={disabled} onClick={() => void attempt('deploy', async () => apply(await api.minioDeploy(), '本机 MinIO 已部署，连接配置已保存。'))}>
        {busy === 'deploy' ? <Loader2 size={16} className="spin"/> : <Container size={16}/>}部署环境
      </button>
    </div>
    <section className="config-card security-settings-card">
      <header><Database size={21}/><div><h2>服务连接</h2><p>录制回放用此存储上传和读取 YAML。</p></div></header>
      <fieldset disabled={disabled} className="performance-fields">
        <label className="field">服务地址<input type="url" placeholder="https://minio.example.com" value={config.endpoint} onChange={event => field('endpoint', event.target.value)}/></label>
        <label className="field">存储桶<input value={config.bucket} onChange={event => field('bucket', event.target.value)}/></label>
        <label className="field">对象前缀<input value={config.prefix} onChange={event => field('prefix', event.target.value)}/></label>
        <label className="field">Access Key<input autoComplete="off" value={config.accessKey} onChange={event => field('accessKey', event.target.value)}/></label>
        <label className="field">Secret Key<div className="security-key">
          <input aria-label="Secret Key" type={showKey ? 'text' : 'password'} autoComplete="new-password" value={displayedSecret}
            placeholder={sameKey && saved?.hasSecret ? '已保存，留空沿用' : '填写 Secret Key'} onChange={event => { setResult(''); setSecretDraft(event.target.value); }}/>
          <button type="button" className="icon-button" aria-label={showKey ? '隐藏 MinIO Secret Key' : '显示 MinIO Secret Key'} aria-pressed={showKey}
            disabled={!displayedSecret} onClick={() => setShowKey(value => !value)}>{showKey ? <EyeOff size={16}/> : <Eye size={16}/>}</button>
        </div></label>
      </fieldset>
      {saved?.warning && <div className="error-banner" role="alert">{saved.warning}</div>}
      {busy === 'deploy' && <p className="security-hint" role="status">正在部署并验证本机 MinIO，请保持 Docker Desktop 运行。</p>}
      {error && <div className="error-banner" role="alert">{error}</div>}
      {result && <div className="connection-reply" role="status">{result}</div>}
      <footer className="security-connect-footer">
        <p>公司服务使用现有的存储桶。连接密钥加密保存在本机。</p>
        <div className="button-group">
          <button className="button" disabled={disabled} onClick={() => void attempt('test', async () => {
            await api.minioTest(connection);
            apply(await api.minioSave(connection), 'MinIO 上传和读取已验证，配置已自动保存。');
          })}>测试连接</button>
          <button className="button primary" disabled={disabled} onClick={() => void attempt('save', async () => {
            await api.minioTest(connection); apply(await api.minioSave(connection), '连接配置已保存，读写验证通过。');
          })}><Plug size={15}/>保存并测试连接</button>
        </div>
      </footer>
    </section>
  </>;
}
