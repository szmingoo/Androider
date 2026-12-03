import React, { useEffect, useRef, useState } from 'react';
import { Check, Container, Database, Eye, EyeOff, FileCode2, Loader2, PlugZap, SquareTerminal, Unplug } from 'lucide-react';
import type { AppState, DatabaseConfig } from '../shared/types';
const api = window.api;
const message = (error: any) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');
const connectionNotes = (state: AppState) => [state.serviceConnections?.mobsf, state.serviceConnections?.figma].map(item => item?.message).filter((note): note is string => Boolean(note));
type Props = { state: AppState; deploying: boolean; deploymentRevision: number; onDeploy: () => void; onState: (state: AppState) => void; notice: (message: string, error?: boolean) => void };

export function DatabasePage({ state, deploying, deploymentRevision, onDeploy, onState, notice }: Props) {
  const [draft, setDraft] = useState<DatabaseConfig>(state.database.config);
  const [busy, setBusy] = useState('');
  const [reply, setReply] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const appliedDeployment = useRef(deploymentRevision);
  useEffect(() => {
    if (appliedDeployment.current === deploymentRevision) return;
    appliedDeployment.current = deploymentRevision;
    setDraft(state.database.config);
    setPasswordVisible(false);
    setReply('');
  }, [deploymentRevision, state.database.config]);
  const task = async (id: string, fn: () => Promise<void>) => { setBusy(id); try { await fn(); } catch (error) { notice(message(error), true); } finally { setBusy(''); } };
  const set = (key: keyof DatabaseConfig, value: unknown) => { setDraft(previous => ({ ...previous, [key]: value })); setReply(''); };
  const save = async () => { const database = await api.databaseSave(draft); setDraft(database.config); setPasswordVisible(false); onState({ ...state, database }); return database; };
  const disabled = deploying || !!busy;
  return <>
    <div className="page-heading"><div><div className="eyebrow">DATABASE CONNECTION</div><h1>数据库配置</h1></div><div className="button-group"><button className="button" disabled={disabled} onClick={onDeploy}>{deploying ? <Loader2 size={16} className="spin"/> : <Container size={16}/>}部署环境</button><button className="button primary" disabled={disabled} onClick={() => void task('save', async () => { await save(); notice('数据库配置已保存'); })}><Check size={16}/>保存配置</button></div></div>
    <div className="info-banner"><Database size={21}/><div><strong>PostgreSQL 数据库</strong><p>保存需求、用例、执行状态、错误信息、最近报告和截图。模型密钥与模拟器配置信息保存在当前电脑。</p></div><span className="tag">PostgreSQL 15+</span></div>
    <div className="database-grid"><section className="config-card"><header><span className="stat-icon purple"><Database size={21}/></span><div><h2>连接信息</h2><p>通过 Docker 部署本机数据库，或填写公司的 PostgreSQL 连接信息。</p></div></header><div className={`db-state ${state.database.connected && state.database.config.enabled ? 'connected' : ''}`}><span className="status-dot"/>{state.database.config.enabled ? state.database.connected ? '数据库模式已启用' : '已启用数据库，当前连接异常' : '当前使用本地文件存储'}</div>
      <fieldset className="database-connection-fields" disabled={disabled}>
        <div className="db-fields">
          <label className="field">主机地址<input aria-label="数据库主机" value={draft.host} onChange={e => set('host', e.target.value)} placeholder="127.0.0.1 或数据库服务器 IP"/></label>
          <label className="field">端口<input aria-label="数据库端口" type="number" value={draft.port} onChange={e => set('port', Number(e.target.value))}/></label>
          <label className="field full">数据库名称<input aria-label="数据库名称" value={draft.database} onChange={e => set('database', e.target.value)}/></label>
          <label className="field">用户名<input aria-label="数据库用户名" value={draft.user} onChange={e => set('user', e.target.value)}/></label>
          <label className="field">密码<div className="input-with-button"><input aria-label="数据库密码" type={passwordVisible ? 'text' : 'password'} autoComplete="off" value={draft.password} onChange={e => set('password', e.target.value)}/><button type="button" className="button" aria-label={passwordVisible ? '隐藏数据库密码' : '显示数据库密码'} aria-pressed={passwordVisible} onClick={() => setPasswordVisible(previous => !previous)}>{passwordVisible ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div></label>
        </div>
        <label className="checkbox-label"><input type="checkbox" checked={draft.ssl} onChange={e => set('ssl', e.target.checked)}/>使用 SSL / TLS（校验服务器证书）</label>
      </fieldset>
      {deploying && <p className="security-hint" role="status">正在部署本机 PostgreSQL。首次部署需要下载镜像，请保持 Docker Desktop 运行。</p>}
      {reply && <div className="connection-reply" style={{ marginTop: 16 }}><Check size={16}/>{reply}</div>}{state.database.error && <div className="error-banner">{state.database.error}</div>}
      <footer>{state.database.config.enabled && <button className="button primary" disabled={disabled} onClick={() => void task('reconnect', async () => { const next = await api.databaseConnect(); onState(next); notice(['数据库已重新连接，待补写结果已同步', ...connectionNotes(next)].join('；')); })}>{busy === 'reconnect' ? <Loader2 size={15} className="spin"/> : <PlugZap size={15}/>}重新连接</button>}<button className="button" disabled={disabled} onClick={() => void task('test', async () => setReply(await api.databaseTest(draft)))}>{busy === 'test' ? <Loader2 size={15} className="spin"/> : <PlugZap size={15}/>}测试连接</button>{state.database.config.enabled ? <button className="button" disabled={disabled} onClick={() => void task('disconnect', async () => { onState(await api.databaseDisconnect()); notice('已切回本地文件模式'); })}><Unplug size={15}/>断开数据库</button> : <button className="button primary" disabled={disabled} onClick={() => void task('connect', async () => { await save(); const next = await api.databaseConnect(); onState(next); notice(['已连接数据库并载入用例与最近结果', ...connectionNotes(next)].join('；')); })}>{busy === 'connect' ? <Loader2 size={15} className="spin"/> : <Database size={15}/>}连接并使用</button>}</footer>
    </section><section className="config-card database-side"><header><span className="stat-icon blue"><FileCode2 size={21}/></span><div><h2>首次使用自己的数据库</h2><p>先建表，再连接工作空间</p></div></header><ol><li>在服务器上创建 PostgreSQL 数据库与用户。</li><li>填写左侧连接信息，点击“保存配置”。</li><li>点击“执行 SQL”，连接通过后自动初始化或升级表结构。</li><li>完成后点击“连接并使用”载入数据库工作空间。</li></ol><button className="button" disabled={disabled} onClick={() => void task('initialize', async () => { await save(); const next = await api.databaseInitialize(); setDraft(next.database.config); setPasswordVisible(false); onState(next); setReply('初始化 SQL 已执行，数据库结构已就绪。'); notice('初始化 SQL 执行完成'); })}>{busy === 'initialize' ? <Loader2 size={16} className="spin"/> : <SquareTerminal size={16}/>}执行 SQL</button><h3>已有数据</h3><p>连接后载入数据库中的用例和结果。本地数据保留在当前电脑，可先导出 JSON，再连接数据库导入。</p><h3>最近报告保留策略</h3><p>每条用例保留最近一次报告，批量运行保留最近一次汇总。数据库中的旧记录、报告附件和本地旧文件自动清理。</p><h3>连接要求</h3><p>填写当前电脑能够访问的 PostgreSQL 服务器地址。数据库及账号由管理员提前创建，账号需要相应的建表或升级权限。重复执行初始化 SQL 会保留已有用例和报告。</p></section></div>
  </>;
}
