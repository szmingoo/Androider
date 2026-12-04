import React, { useEffect, useState } from 'react';
import { Check, CheckCircle2, CircleHelp, Eye, EyeOff, FileText, Loader2, Play, PlugZap, RefreshCw, Sparkles } from 'lucide-react';
import { emptyTextModel, isLocalLmStudioTarget, usesMiniCpmAdapter, midsceneModelFamily, modelKindLabels, modelProviders, type ModelKind, type ModelProvider, type WorkspaceModel } from '../shared/model-config';
import type { Settings } from '../shared/types';

const api = window.api;
const providerIds = Object.keys(modelProviders) as ModelProvider[];
type ModelAction = 'list' | 'test' | 'start';
const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': Error: /, '');

export function ModelPage({ initial, migration, onSave, notice }: {
  initial: Settings; migration?: string; onSave: (settings: Settings) => Promise<Settings>; notice: (text: string) => void;
}) {
  const [vision, setVision] = useState(initial.model);
  const [text, setText] = useState(initial.textModel ?? emptyTextModel);
  const [pending, setPending] = useState<'save' | { kind: ModelKind; action: ModelAction }>();
  const [error, setError] = useState('');
  const canSave = !!vision.baseUrl.trim() && (!text.model.trim() || !!text.baseUrl.trim());

  async function save() {
    setPending('save'); setError('');
    try {
      const saved = await onSave({ ...initial, model: vision, textModel: text.model.trim() ? text : undefined });
      setVision(saved.model); setText(saved.textModel ?? emptyTextModel);
      notice('模型配置已保存');
    } catch (cause) { setError(errorText(cause)); }
    finally { setPending(undefined); }
  }

  return <>
    <div className="page-heading"><div><h1>模型配置</h1></div>
      <button className="button primary" disabled={!!pending || !canSave} onClick={() => void save()}>
        {pending === 'save' ? <Loader2 size={16} className="spin"/> : <Check size={16}/>}保存配置
      </button>
    </div>
    {migration && <p className="form-note" role="status"><CircleHelp size={15}/>{migration}</p>}
    {error && <p className="error-banner" role="alert">{error}</p>}
    <div className="model-config-layout">
      <ModelConnection kind="vision" model={vision} setModel={setVision} pending={pending} setPending={setPending}/>
      <ModelConnection kind="text" model={text} setModel={setText} pending={pending} setPending={setPending}/>
    </div>
  </>;
}

function ModelConnection({ kind, model, setModel, pending, setPending }: {
  kind: ModelKind; model: WorkspaceModel; setModel: React.Dispatch<React.SetStateAction<WorkspaceModel>>;
  pending: 'save' | { kind: ModelKind; action: ModelAction } | undefined;
  setPending: (value?: 'save' | { kind: ModelKind; action: ModelAction }) => void;
}) {
  const [models, setModels] = useState<string[]>([]);
  const [downloaded, setDownloaded] = useState<string[]>([]);
  const [revealed, setRevealed] = useState(false);
  const [reply, setReply] = useState('');
  const [error, setError] = useState('');
  const busy = typeof pending === 'object' && pending.kind === kind ? pending.action : undefined;
  const provider = modelProviders[model.provider];
  const vision = kind === 'vision';
  const title = modelKindLabels[kind];
  const family = midsceneModelFamily(model);
  const adapter = usesMiniCpmAdapter(model) ? 'MiniCPM-V' : family || 'OpenAI 兼容通用模式';
  const canTest = Boolean(model.baseUrl.trim() && model.model.trim());
  const local = isLocalLmStudioTarget(model);
  useEffect(() => { if (pending === 'save') setRevealed(false); }, [pending]);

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
    update({ provider: id, baseUrl: preset.baseUrl, model: vision ? preset.model : '', apiKey: '' });
    clearLists(); setRevealed(false);
  }
  function clearLists() { setModels([]); setDownloaded([]); }
  async function task(actionName: ModelAction, action: () => Promise<void>) {
    setPending({ kind, action: actionName }); setReply(''); setError('');
    try { await action(); }
    catch (cause) { setError(errorText(cause)); }
    finally { setPending(undefined); }
  }
  const launch = () => task('start', async () => {
    const result = await api.startLmStudioModel(model, kind);
    if (result.instanceId) {
      update({ model: result.instanceId });
      setReply(`LM Studio 模型 ${result.instanceId} 已就绪。保存配置后即可使用。`);
    } else {
      setReply('请在下方选择已下载的模型，再点击启动。');
    }
    setDownloaded(result.instanceId ? [] : result.models);
  });

  return <section className="config-card unified-model" aria-labelledby={`${kind}-model-title`}>
      <header><span className="stat-icon purple">{vision ? <Sparkles size={21}/> : <FileText size={21}/>}</span><div><h2 id={`${kind}-model-title`}>{title}</h2><p>{vision ? '用于截图识别、页面对比中的图像分析和 AI 界面执行。' : '用于根据需求文档生成测试用例。'}</p></div></header>
      <fieldset disabled={!!pending}>
        <label className="field">模型厂商
          <select aria-label="模型厂商" value={model.provider} onChange={event => pickProvider(event.target.value as ModelProvider)}>
            {providerIds.map(id => <option key={id} value={id}>{modelProviders[id].name}</option>)}
          </select>
        </label>
        <label className="field">服务地址 <span className="field-helper">Base URL</span>
          <input aria-label="服务地址" value={model.baseUrl} placeholder={provider.baseUrl || 'https://example.com/v1'} onChange={event => {
            update({ baseUrl: event.target.value }); clearLists();
          }}/>
          {model.provider === 'local' && <small>填写本地服务的兼容地址，例如 LM Studio 的 http://localhost:1234/v1 或 Ollama 的 http://localhost:11434/v1。</small>}
        </label>
        <label className="field">API Key <span className="field-helper">本地免鉴权可留空</span>
          <div className="input-with-button"><input aria-label="API Key" type={revealed ? 'text' : 'password'} autoComplete="off" value={model.apiKey}
            placeholder="输入模型服务的 API Key" onChange={event => { update({ apiKey: event.target.value }); clearLists(); }}/>
            <button type="button" className="button" aria-label={revealed ? '隐藏 API Key' : '显示 API Key'} aria-pressed={revealed}
              onClick={() => setRevealed(!revealed)}>{revealed ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div>
        </label>
        <label className="field">模型名称
          <div className="input-with-button"><input aria-label="模型名称" list={`available-models-${kind}`} value={model.model}
            placeholder={model.provider === 'doubao' ? '输入模型 ID 或推理接入点 ID' : '输入服务返回的模型 ID'}
            onChange={event => update({ model: event.target.value })}/>
            <datalist id={`available-models-${kind}`}>{models.map(id => <option value={id} key={id}/>)}</datalist>
            <button className="button" disabled={!model.baseUrl.trim()} onClick={() => void task('list', async () => {
              const { ids, source } = await api.listModels(model, kind);
              setModels(ids);
              if (ids.length === 1) update({ model: ids[0] });
              if (source === 'lm-studio') {
                setReply(ids.length ? `LM Studio 当前有 ${ids.length} 个已加载的${title}。` : `LM Studio 当前没有已加载的${title}。`);
              } else {
                setReply(ids.length ? `服务返回了 ${ids.length} 个模型 ID，可在模型名称中选择。` : '此服务未返回模型列表，请手工填写模型 ID。');
              }
            })}>{busy === 'list' ? <Loader2 size={15} className="spin"/> : <RefreshCw size={15}/>}读取列表</button></div>
        </label>
        {local && downloaded.length > 0 && <label className="field">LM Studio 已下载模型
          <select aria-label="LM Studio 已下载模型" value={downloaded.includes(model.model) ? model.model : ''} onChange={event => update({ model: event.target.value })}>
            <option value="">选择模型</option>{downloaded.map(id => <option key={id} value={id}>{id}</option>)}
          </select>
        </label>}
      </fieldset>
      {vision && model.model.trim() && <p className="form-note"><CircleHelp size={15}/>Midscene 已自动选择 {adapter}，用于解析模型的界面指令和点击坐标。</p>}
      {error && <p className="error-banner" role="alert">{error}</p>}
      {reply && <div className="connection-reply" role="status"><CheckCircle2 size={16}/><span>{reply}</span></div>}
      <footer><span className="muted">API Key 使用 Windows 凭据加密保存。</span>
        <div className="model-actions">
          {local && <button className="button" disabled={!!pending} onClick={() => void launch()}>
            {busy === 'start' ? <Loader2 size={15} className="spin"/> : <Play size={15}/>}启动 LM Studio 模型
          </button>}
          <button className="button" disabled={!!pending || !canTest} onClick={() => void task('test', async () => setReply(await api.testModel(model, kind)))}>
            {busy === 'test' ? <Loader2 size={15} className="spin"/> : <PlugZap size={15}/>}测试连接
          </button>
        </div>
      </footer>
    </section>;
}
