import React, { useEffect, useState } from 'react';
import { Check, CheckCircle2, CircleHelp, Download, Eye, EyeOff, FileText, Loader2, PlugZap, Power, RefreshCw, Sparkles } from 'lucide-react';
import { emptyTextModel, modelKindLabels, type LmStudioDeployProgress, type LmStudioDeployResult, type ModelKind, type WorkspaceModel } from '../shared/model-config';
import type { Settings } from '../shared/types';

const api = window.api;
type ModelAction = 'list' | 'test' | 'deploy' | 'stop';
const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': Error: /, '');

export function ModelPage({ initial, migration, onSave, notice }: {
  initial: Settings; migration?: string; onSave: (settings: Settings) => Promise<Settings>; notice: (text: string) => void;
}) {
  const [vision, setVision] = useState(initial.model);
  const [text, setText] = useState(initial.textModel ?? emptyTextModel);
  const [pending, setPending] = useState<'save' | { kind: ModelKind; action: ModelAction }>();
  const [error, setError] = useState('');
  const [deployProgress, setDeployProgress] = useState<Partial<Record<ModelKind, { message: string; state: LmStudioDeployProgress['state'] }>>>({});
  const canSave = !!vision.baseUrl.trim() && (!text.model.trim() || !!text.baseUrl.trim());
  useEffect(() => api.onLmStudioDeploy(update => setDeployProgress(current => ({
    ...current, [update.kind]: { message: update.message, state: update.state }
  }))), []);

  async function save() {
    setPending('save'); setError('');
    try {
      const saved = await onSave({ ...initial, model: vision, textModel: text.model.trim() ? text : undefined });
      setVision(saved.model); setText(saved.textModel ?? emptyTextModel);
      notice('模型配置已保存');
    } catch (cause) { setError(errorText(cause)); }
    finally { setPending(undefined); }
  }

  // 自动落盘：合并指定卡片的模型配置并保存，避免只回填界面、settings.json 仍是旧值。
  async function persistModel(kind: ModelKind, nextModel: WorkspaceModel) {
    const saved = await onSave({
      ...initial,
      model: kind === 'vision' ? nextModel : vision,
      textModel: kind === 'text' ? (nextModel.model.trim() ? nextModel : undefined) : (text.model.trim() ? text : undefined)
    });
    setVision(saved.model); setText(saved.textModel ?? emptyTextModel);
    return saved;
  }

  // 部署成功后自动落盘
  async function saveDeployed(kind: ModelKind, deployed: LmStudioDeployResult) {
    return persistModel(kind, { baseUrl: deployed.baseUrl, model: deployed.model, apiKey: deployed.apiKey });
  }

  // 测试连接成功后自动落盘
  async function saveTested(kind: ModelKind, tested: WorkspaceModel) {
    await persistModel(kind, tested);
    notice('连接成功，模型配置已自动保存');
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
      <ModelConnection kind="vision" model={vision} setModel={setVision} pending={pending} setPending={setPending} deployProgress={deployProgress.vision} onDeployed={saveDeployed} onTested={saveTested}/>
      <ModelConnection kind="text" model={text} setModel={setText} pending={pending} setPending={setPending} deployProgress={deployProgress.text} onDeployed={saveDeployed} onTested={saveTested}/>
    </div>
  </>;
}

function ModelConnection({ kind, model, setModel, pending, setPending, deployProgress, onDeployed, onTested }: {
  kind: ModelKind; model: WorkspaceModel; setModel: React.Dispatch<React.SetStateAction<WorkspaceModel>>;
  pending: 'save' | { kind: ModelKind; action: ModelAction } | undefined;
  setPending: (value?: 'save' | { kind: ModelKind; action: ModelAction }) => void;
  deployProgress?: { message: string; state: LmStudioDeployProgress['state'] };
  onDeployed: (kind: ModelKind, deployed: LmStudioDeployResult) => Promise<Settings>;
  onTested: (kind: ModelKind, model: WorkspaceModel) => Promise<void>;
}) {
  const [models, setModels] = useState<string[]>([]);
  const [revealed, setRevealed] = useState(false);
  const [reply, setReply] = useState('');
  const [error, setError] = useState('');
  const busy = typeof pending === 'object' && pending.kind === kind ? pending.action : undefined;
  const vision = kind === 'vision';
  const title = modelKindLabels[kind];
  const canTest = Boolean(model.baseUrl.trim() && model.model.trim());
  useEffect(() => { if (pending === 'save') setRevealed(false); }, [pending]);

  function update(changes: Partial<WorkspaceModel>) {
    setModel(current => {
      const next = { ...current, ...changes };
      if (next.model !== current.model || next.baseUrl !== current.baseUrl) delete next.legacyFamily;
      return next;
    });
    setReply(''); setError('');
  }
  function clearLists() { setModels([]); }
  // deploy/stop 有专属进度条反馈错误，不再写入通用 banner，避免同一错误显示两处。
  async function task(actionName: ModelAction, action: () => Promise<void>, reportByProgress = false) {
    setPending({ kind, action: actionName }); setReply(''); setError('');
    try { await action(); }
    catch (cause) { if (!reportByProgress) setError(errorText(cause)); }
    finally { setPending(undefined); }
  }

  return <section className="config-card unified-model" aria-labelledby={`${kind}-model-title`}>
      <header><span className="stat-icon purple">{vision ? <Sparkles size={21}/> : <FileText size={21}/>}</span><div><h2 id={`${kind}-model-title`}>{title}</h2></div>
        <div className="lm-model-actions">
          <button className="button" disabled={!!pending} onClick={() => void task('deploy', async () => {
            const deployed = await api.deployLmStudioModel(kind);
            try {
              await onDeployed(kind, deployed);
              clearLists();
              setReply(`${deployed.model} 已部署并加载，模型信息已自动填写并保存。`);
            } catch (cause) {
              setError(`模型已部署，但自动保存失败：${errorText(cause)}`);
            }
          }, true)}>{busy === 'deploy' ? <Loader2 size={15} className="spin"/> : <Download size={15}/>}部署 LM Studio 模型</button>
          <button className="button" disabled={!!pending} title="仅从 LM Studio 内存中卸载模型，不会删除已下载的模型文件" onClick={() => void task('stop', async () => {
            const stopped = await api.stopLmStudioModel(kind);
            setReply(stopped.message);
          }, true)}>{busy === 'stop' ? <Loader2 size={15} className="spin"/> : <Power size={15}/>}停运 LM Studio 模型</button>
        </div>
      </header>
      {deployProgress && <p className={`form-note deploy-progress ${deployProgress.state}`} role="status">
        {deployProgress.state === 'done' ? <CheckCircle2 size={15}/> : <CircleHelp size={15}/>}{deployProgress.message}
      </p>}
      <fieldset disabled={!!pending}>
        <label className="field">服务地址 <span className="field-helper">Base URL</span>
          <input aria-label="服务地址" value={model.baseUrl} placeholder="https://example.com/v1" onChange={event => {
            update({ baseUrl: event.target.value }); clearLists();
          }}/>
          <small>填写任意 OpenAI 兼容服务的地址（本地部署工具或云端服务均可），例如 http://localhost:1234/v1、http://localhost:11434/v1 或 HTTPS 云端地址。模型类型会自动识别。</small>
        </label>
        <label className="field">API Key <span className="field-helper">本地免鉴权可留空</span>
          <div className="input-with-button"><input aria-label="API Key" type={revealed ? 'text' : 'password'} autoComplete="off" value={model.apiKey}
            placeholder="输入模型服务的 API Key" onChange={event => { update({ apiKey: event.target.value }); clearLists(); }}/>
            <button type="button" className="button" aria-label={revealed ? '隐藏 API Key' : '显示 API Key'} aria-pressed={revealed}
              onClick={() => setRevealed(!revealed)}>{revealed ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div>
        </label>
        <label className="field">模型名称
          <div className="input-with-button"><input aria-label="模型名称" list={`available-models-${kind}`} value={model.model}
            placeholder={/^(ep-|doubao)/i.test(model.model) ? '输入模型 ID 或推理接入点 ID' : '输入服务返回的模型 ID'}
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
      </fieldset>
      {error && <p className="error-banner" role="alert">{error}</p>}
      {reply && <div className="connection-reply" role="status"><CheckCircle2 size={16}/><span>{reply}</span></div>}
      <footer><span className="muted">API Key 使用 Windows 凭据加密保存。</span>
        <div className="model-actions">
          <button className="button" disabled={!!pending || !canTest} onClick={() => void task('test', async () => {
            const message = await api.testModel(model, kind);
            setReply(message);
            try { await onTested(kind, model); }
            catch (cause) { setError(`连接成功，但自动保存失败：${errorText(cause)}`); }
          })}>
            {busy === 'test' ? <Loader2 size={15} className="spin"/> : <PlugZap size={15}/>}测试连接
          </button>
        </div>
      </footer>
    </section>;
}
