import React, { useState } from 'react';
import { Check, CheckCircle2, CircleHelp, Eye, EyeOff, Loader2, PlugZap, RefreshCw, Sparkles } from 'lucide-react';
import { usesMiniCpmAdapter, midsceneModelFamily, modelProviders, type ModelProvider, type WorkspaceModel } from '../shared/model-config';
import type { Settings } from '../shared/types';

const api = window.api;
const providerIds = Object.keys(modelProviders) as ModelProvider[];

export function ModelPage({ initial, migration, onSave, notice }: {
  initial: Settings; migration?: string; onSave: (settings: Settings) => Promise<Settings>; notice: (text: string) => void;
}) {
  const [model, setModel] = useState(initial.model);
  const [models, setModels] = useState<string[]>([]);
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState<'save' | 'list' | 'test'>();
  const [reply, setReply] = useState('');
  const [error, setError] = useState('');
  const provider = modelProviders[model.provider];
  const family = midsceneModelFamily(model);
  const adapter = usesMiniCpmAdapter(model) ? 'MiniCPM-V' : family || 'OpenAI 兼容通用模式';

  function update(changes: Partial<WorkspaceModel>) {
    setModel(current => {
      const next = { ...current, ...changes };
      if (next.provider !== current.provider || next.model !== current.model || next.baseUrl !== current.baseUrl) delete next.legacyFamily;
      return next;
    });
    setReply(''); setError('');
  }
  function pickProvider(id: ModelProvider) {
    const preset = modelProviders[id];
    update({ provider: id, baseUrl: preset.baseUrl, model: preset.model, apiKey: '' });
    setModels([]); setRevealed(false);
  }
  async function task(kind: NonNullable<typeof busy>, action: () => Promise<void>) {
    setBusy(kind); setReply(''); setError('');
    try { await action(); }
    catch (cause) { setError((cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': Error: /, '')); }
    finally { setBusy(undefined); }
  }
  const canTest = Boolean(model.baseUrl.trim() && model.model.trim());

  return <>
    <div className="page-heading"><div><h1>模型配置</h1></div>
      <button className="button primary" disabled={!!busy || !canTest} onClick={() => void task('save', async () => {
        const saved = await onSave({ ...initial, model });
        setModel(saved.model); setRevealed(false); notice('模型配置已保存');
      })}>{busy === 'save' ? <Loader2 size={16} className="spin"/> : <Check size={16}/>}保存配置</button>
    </div>
    <section className="config-card unified-model">
      <header><span className="stat-icon purple"><Sparkles size={21}/></span><div><h2>模型连接</h2><p>使用支持图文输入的 OpenAI 兼容 Chat Completions 服务。</p></div></header>
      {migration && <p className="form-note" role="status"><CircleHelp size={15}/>{migration}</p>}
      <fieldset disabled={!!busy}>
        <label className="field">模型厂商
          <select aria-label="模型厂商" value={model.provider} onChange={event => pickProvider(event.target.value as ModelProvider)}>
            {providerIds.map(id => <option key={id} value={id}>{modelProviders[id].name}</option>)}
          </select>
        </label>
        <label className="field">服务地址 <span className="field-helper">Base URL</span>
          <input aria-label="服务地址" value={model.baseUrl} placeholder={provider.baseUrl || 'https://example.com/v1'} onChange={event => {
            update({ baseUrl: event.target.value }); setModels([]);
          }}/>
          {model.provider === 'local' && <small>填写本地服务的兼容地址，例如 LM Studio 的 http://localhost:1234/v1 或 Ollama 的 http://localhost:11434/v1。</small>}
        </label>
        <label className="field">API Key <span className="field-helper">本地免鉴权可留空</span>
          <div className="input-with-button"><input aria-label="API Key" type={revealed ? 'text' : 'password'} autoComplete="off" value={model.apiKey}
            placeholder="输入模型服务的 API Key" onChange={event => { update({ apiKey: event.target.value }); setModels([]); }}/>
            <button type="button" className="button" aria-label={revealed ? '隐藏 API Key' : '显示 API Key'} aria-pressed={revealed}
              onClick={() => setRevealed(!revealed)}>{revealed ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div>
        </label>
        <label className="field">模型名称
          <div className="input-with-button"><input aria-label="模型名称" list="available-models" value={model.model}
            placeholder={model.provider === 'doubao' ? '输入模型 ID 或推理接入点 ID' : '输入服务返回的模型 ID'}
            onChange={event => update({ model: event.target.value })}/>
            <datalist id="available-models">{models.map(id => <option value={id} key={id}/>)}</datalist>
            <button className="button" disabled={!model.baseUrl.trim()} onClick={() => void task('list', async () => {
              const { ids, source } = await api.listModels(model);
              setModels(ids);
              if (ids.length === 1) update({ model: ids[0] });
              if (source === 'lm-studio') {
                setReply(ids.length ? `LM Studio 当前有 ${ids.length} 个已加载的聊天模型。` : 'LM Studio 当前没有已加载的聊天模型。');
              } else {
                setReply(ids.length ? `服务返回了 ${ids.length} 个模型 ID，可在模型名称中选择。` : '此服务未返回模型列表，请手工填写模型 ID。');
              }
            })}>{busy === 'list' ? <Loader2 size={15} className="spin"/> : <RefreshCw size={15}/>}读取列表</button></div>
        </label>
      </fieldset>
      {model.model.trim() && <p className="form-note"><CircleHelp size={15}/>Midscene 已自动选择 {adapter}，用于解析模型的界面指令和点击坐标。</p>}
      {error && <p className="error-banner" role="alert">{error}</p>}
      {reply && <div className="connection-reply" role="status"><CheckCircle2 size={16}/><span>{reply}</span></div>}
      <footer><span className="muted">API Key 使用 Windows 凭据加密保存。</span>
        <button className="button" disabled={!!busy || !canTest} onClick={() => void task('test', async () => setReply(await api.testModel(model)))}>
          {busy === 'test' ? <Loader2 size={15} className="spin"/> : <PlugZap size={15}/>}测试连接
        </button>
      </footer>
    </section>
  </>;
}
