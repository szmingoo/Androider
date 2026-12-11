import React, { useEffect, useRef, useState } from 'react';
import { Database } from 'lucide-react';
import { DatabasePage } from './DatabasePages';
import { DeviceLogs } from './DeviceLogs';
import { InstallationPage } from './InstallationPage';
import { summarizeInstallation, type InstallationReport } from '../shared/installation';
import { UninstallationPage } from './UninstallationPage';
import { WeakNetworkPage } from './WeakNetworkPage';
import type { WeakNetworkProfileId } from '../shared/weak-network';
import { summarizeUninstall, type UninstallReport } from '../shared/uninstall';
import { FigmaConfigPage, VisualComparisonPage } from './VisualComparisonPage';
import { PerformancePage } from './PerformancePage';
import { ModelPage } from './ModelPage';
import { ExplorationPage } from './ExplorationPage';
import { StabilityLoopPage } from './StabilityLoopPage';
import { SecurityPage } from './SecurityPage';
import { SecurityConfigPage } from './SecurityConfigPage';
import { MinioConfigPage } from './MinioConfigPage';
import { RegressionPage } from './RegressionPage';
import { useRegressionApplications } from './RegressionDialogs';
import { ApkDiffPage } from './ApkDiffPage';
import { CodeScanPage } from './CodeScanPage';
import { GitLabSettingsPage, OcrSettingsPage } from './CodeScanSettings';
import { Modal } from './Modal';
import { codeScanLabels } from '../shared/code-scan';
import { createRoot } from 'react-dom/client';
import { Activity, ArrowRight, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, ClipboardList, Code2, Container, Download, FileCode2, FileText, FolderOpen, GitBranch, GitCompareArrows, Images, Layers3, Loader2, MonitorSmartphone, Pencil, Play, Plus, PlugZap, Power, RefreshCw, Search, Settings2, ShieldAlert, ShieldCheck, Sparkles, Square, Trash2, Upload, WandSparkles, X, XCircle } from 'lucide-react';
import type { AppState, Project, Settings, Device, MumuInstanceInfo, Run, TestCase, StabilitySummary, SecurityScan, InstalledApplication } from '../shared/types';
import { findDevice, selectedDeviceIds } from '../shared/devices';
import { caseExecutionStatus } from '../shared/case-status';
import { PackagePicker } from './PackagePicker';

// 从第一台已选中的在线实例读取已安装应用，供执行设置与执行入口共用（支持下拉查询 + 手输模糊匹配）。
function useInstalledApps(devices: Device[], selected: string[]) {
  const [state, setState] = React.useState<{ key: string; apps: InstalledApplication[]; loading: boolean }>({ key: '', apps: [], loading: false });
  const deviceId = devices.find(device => device.state === 'device' && selected.includes(device.id))?.id ?? '';
  useEffect(() => {
    if (!deviceId) { setState({ key: '', apps: [], loading: false }); return; }
    let cancelled = false;
    setState(previous => ({ ...previous, key: deviceId, loading: true }));
    void api.applications(deviceId).then(apps => {
      if (!cancelled) setState({ key: deviceId, apps, loading: false });
    }).catch(() => {
      if (!cancelled) setState({ key: deviceId, apps: [], loading: false });
    });
    return () => { cancelled = true; };
  }, [deviceId]);
  return { apps: state.key === deviceId ? state.apps : [], loading: Boolean(deviceId) && state.key !== deviceId, hasDevice: Boolean(deviceId) };
}
import { currentActivity, RunProgressBanner, RunProgressSummary } from './RunProgress';
import './style.css';

declare const ANDROIDER_VERSION: string;
const api = window.api;
const statusText: Record<string, string> = { pending: '等待中', running: '执行中', passed: '通过', failed: '失败', cancelled: '已停止', skipped: '未执行', completed: '已完成' };
const formatTime = (time: string) => new Date(time).toLocaleString('zh-CN', { hour12: false });
const errorText = (error: any) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');
const localServiceNames = { postgres: 'PostgreSQL', mobsf: 'MobSF' } as const;
type LocalService = keyof typeof localServiceNames;

const scanNavigation = [
  { id: 'code-review', kind: 'review', icon: FileCode2 },
  { id: 'code-security', kind: 'security', icon: ShieldCheck },
  { id: 'code-performance', kind: 'performance', icon: Activity }
] as const;
const settingsNavigation = [
  { id: 'models', label: '模型配置', icon: Sparkles }, { id: 'devices', label: '模拟器配置', icon: MonitorSmartphone },
  { id: 'database', label: '数据库配置', icon: Database }, { id: 'minio-config', label: 'MinIO 连接配置', icon: Database },
  { id: 'security-config', label: 'MobSF 连接配置', icon: PlugZap }, { id: 'figma-config', label: 'Figma 连接配置', icon: PlugZap },
  { id: 'gitlab-config', label: 'GitLab 配置', icon: GitBranch }, { id: 'ocr-config', label: '扫描服务配置', icon: Container }
] as const;
const workspaceLabels = { cases: '测试用例', regression: '录制回放', 'apk-diff': '版本差异', visual: '页面对比', installation: '安装升级', uninstall: '卸载应用',
  security: '安全扫描', exploration: '探索测试', 'stability-loop': '稳定性测试', performance: '性能监控', 'weak-network': '弱网测试' } as const;
type Page = keyof typeof workspaceLabels | typeof scanNavigation[number]['id'] | typeof settingsNavigation[number]['id'];

function App() {
  const [state, setState] = useState<AppState>();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => { try { return localStorage.getItem('androider.sidebarCollapsed') === 'true'; } catch { return false; } });
  const [settingsExpanded, setSettingsExpanded] = useState(true);
  const [codeScanExpanded, setCodeScanExpanded] = useState(true);
  const [page, setPage] = useState<Page>('cases');
  const scanSection = scanNavigation.find(item => item.id === page);
  const settingsSection = settingsNavigation.find(item => item.id === page);
  const pageLabel = scanSection ? codeScanLabels[scanSection.kind] : settingsSection?.label || workspaceLabels[page as keyof typeof workspaceLabels];
  const [explorationRun, setExplorationRun] = useState<StabilitySummary>();
  const [securityRun, setSecurityRun] = useState<SecurityScan>();
  const [deploying, setDeploying] = useState<Partial<Record<LocalService, boolean>>>({});
  const [deploymentRevisions, setDeploymentRevisions] = useState<Partial<Record<LocalService, number>>>({});
  const [toast, setToast] = useState<{ text: string; error?: boolean }>();
  const [devices, setDevices] = useState<Device[]>([]);
  const [selectedDevices, setSelectedDevices] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem('selectedDevices') || '[]'); } catch { return []; } });
  const [deviceBusy, setDeviceBusy] = useState(false);
  const [deviceError, setDeviceError] = useState('');
  const [installing, setInstalling] = useState(false);
  const [installationReport, setInstallationReport] = useState<InstallationReport>();
  const [uninstalling, setUninstalling] = useState(false);
  const [uninstallReport, setUninstallReport] = useState<UninstallReport>();
  const deviceRequest = useRef<Promise<void> | null>(null);
  const autoSelectDevice = useRef(true);
  const [search, setSearch] = useState('');
  const [selectedCases, setSelectedCases] = useState<number[]>([]);
  const [runTarget, setRunTarget] = useState<{ ids: number[]; kind: 'single' | 'batch' }>();
  const [pagination, setPagination] = useState(1);
  const [editor, setEditor] = useState<TestCase | 'new' | 'import'>();
  const [draftCase, setDraftCase] = useState({ name: '', steps: '', expected: '' });
  const [savingCase, setSavingCase] = useState(false);
  const [caseError, setCaseError] = useState('');
  const [deleteCase, setDeleteCase] = useState<TestCase>();
  const [generationOpen, setGenerationOpen] = useState(false);
  const [requirement, setRequirement] = useState('');
  const [requirementName, setRequirementName] = useState('');
  const [generating, setGenerating] = useState(false);
  const generatingRef = useRef(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [runOpen, setRunOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [activeRun, setActiveRun] = useState<Run>();
  const [image, setImage] = useState<{ title: string; src: string }>();
  const stateRef = useRef(state);
  stateRef.current = state;
  const notice = (text: string, error = false) => setToast({ text, error });
  async function installOrUpgrade(previewId: string) {
    setInstalling(true);
    try {
      const report = await api.installOrUpgrade(previewId);
      setInstallationReport(report);
      const counts = summarizeInstallation(report);
      notice(`安装升级完成，${counts.verified} 台已核实，${counts.failed} 台失败，${counts.unverified} 台待核实，${counts.skipped} 台未执行。`,
        Boolean(counts.failed || counts.unverified || counts.skipped));
    } finally {
      setInstalling(false);
    }
  }
  async function uninstallApplications(ids: string[], packageName: string) {
    setUninstalling(true);
    try {
      const report = await api.uninstallApplications(ids, packageName);
      if (!report) return;
      setUninstallReport(report);
      const results = summarizeUninstall(report);
      notice(`卸载完成，${results.passed} 台已核实，${results.failed} 台失败，${results.unverified} 台无法核实。`, !!(results.failed || results.unverified));
    } finally {
      setUninstalling(false);
    }
  }
  async function deploy(service: LocalService) {
    setDeploying(previous => ({ ...previous, [service]: true }));
    try {
      if (service === 'postgres') {
        const database = await api.databaseDeploy();
        setState(previous => previous && { ...previous, database });
      } else await api.securityDeploy();
      setDeploymentRevisions(previous => ({ ...previous, [service]: (previous[service] ?? 0) + 1 }));
      notice(`本机 ${localServiceNames[service]} 已就绪，连接配置已保存。`);
    } catch (error) { notice(errorText(error), true); }
    finally { setDeploying(previous => ({ ...previous, [service]: false })); }
  }
  async function attempt<T,>(fn: () => Promise<T>): Promise<T | undefined> { try { return await fn(); } catch (error) { notice(errorText(error), true); } }
  async function refreshState() { const next = await api.state(); setState(next); return next; }
  function updateDevices(found: Device[]) {
    setDevices(previous => JSON.stringify(previous) === JSON.stringify(found) ? previous : found);
    setSelectedDevices(previous => {
      const online = found.filter(device => device.state === 'device');
      const selected = previous.length ? [...new Set(previous.map(id => findDevice(online, id)?.id ?? id))]
        : autoSelectDevice.current && online.length === 1 ? [online[0].id] : [];
      return previous.length === selected.length && previous.every((id, index) => id === selected[index]) ? previous : selected;
    });
  }
  async function refreshDevices(showProgress = true) {
    if (showProgress) setDeviceBusy(true);
    try {
      deviceRequest.current ??= api.devices().then(found => {
        setDeviceError('');
        updateDevices(found);
      }).catch(error => {
        setDeviceError(errorText(error));
        updateDevices([]);
        throw error;
      }).finally(() => { deviceRequest.current = null; });
      await deviceRequest.current;
    } catch (error) { if (showProgress) notice(errorText(error), true); }
    finally { if (showProgress) setDeviceBusy(false); }
  }
  useEffect(() => {
    void attempt(async () => { const initial = await refreshState(); setRequirement(initial.project.requirement); setRequirementName(initial.project.requirementName); setPrompt(initial.prompt); });
    return api.onRun(run => {
      setActiveRun(run);
      setState(previous => previous ? { ...previous, runs: [run, ...previous.runs.filter(r => r.id !== run.id)] } : previous);
      if (run.status !== 'running') {
        void refreshState();
        if (run.weakNetwork && run.error) notice(run.error, true);
        else notice(run.status === 'cancelled' ? '测试已停止，报告已保存' : `测试结束：${run.results.filter(r => r.status === 'passed').length} 项通过，${run.results.filter(r => r.status === 'failed').length} 项失败`);
      }
    });
  }, []);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      await refreshDevices(false);
      if (!stopped) timer = setTimeout(poll, 5000);
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, []);
  useEffect(() => {
    if (!['installation', 'uninstall', 'performance', 'exploration', 'stability-loop', 'security', 'visual', 'weak-network', 'devices'].includes(page)) return;
    void refreshDevices();
  }, [page]);
  useEffect(() => { localStorage.setItem('selectedDevices', JSON.stringify(selectedDevices)); }, [selectedDevices]);
  useEffect(() => { try { localStorage.setItem('androider.sidebarCollapsed', String(sidebarCollapsed)); } catch { /* Navigation remains usable when preferences cannot be saved. */ } }, [sidebarCollapsed]);
  useEffect(() => {
    let updated = false;
    const unsubscribe = api.onStability(update => { if (update.session.purpose || !update.session.options.exploratory) return; updated = true; setExplorationRun(['starting', 'running', 'stopping'].includes(update.session.status) ? update.session : undefined); });
    void api.stabilityState().then(next => { if (!updated) setExplorationRun(next.sessions.find(item => !item.purpose && item.options.exploratory && item.id === next.activeId)); }).catch(() => {});
    return unsubscribe;
  }, []);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(undefined), toast.error ? 10000 : 4500); return () => clearTimeout(timer); }, [toast]);
  useEffect(() => {
    let updated = false;
    const unsubscribe = api.onSecurity(record => {
      updated = true; setSecurityRun(record.status === 'running' ? record : undefined);
      if (record.status === 'completed') notice(`安全扫描已完成。高风险 ${record.counts.high} 项，警告 ${record.counts.warning} 项`);
      if (record.status === 'partial') notice('安全扫描部分完成，可查看已保存的结果。');
    });
    void api.securityState().then(state => { if (!updated) setSecurityRun(state.scans.find(item => item.id === state.activeId)); }).catch(() => {});
    return unsubscribe;
  }, []);
  useEffect(() => { setPagination(1); }, [search]);
  useEffect(() => { if (['models', 'devices', 'database', 'minio-config', 'security-config', 'figma-config'].includes(page)) setSettingsExpanded(true); }, [page]);
  if (!state) return <div className="loading"><Loader2 className="spin"/><p>正在打开测试工作台…</p>{toast && <p className="error-text">{toast.text}</p>}</div>;
  const { project, settings } = state;
  const runs = state.runs.filter(run => !run.weakNetwork);
  const ordinaryActiveRun = activeRun?.weakNetwork ? undefined : activeRun;
  const weakNetworkRun = activeRun?.weakNetwork ? activeRun : state.runs.find(run => run.weakNetwork);
  const latestRun = (activeRun?.status === 'running' ? activeRun : ordinaryActiveRun) || runs[0];
  const running = latestRun?.status === 'running';
  const readyDevices = devices.filter(d => d.state === 'device' && selectedDevices.includes(d.id));
  const latestBatch = runs.find(r => r.kind === 'batch' && r.status !== 'running');
  const filtered = project.cases.filter(c => `${c.id} ${c.name} ${c.steps} ${c.expected}`.toLowerCase().includes(search.toLowerCase()));
  const pages = Math.max(1, Math.ceil(filtered.length / 30));
  const visible = filtered.slice((Math.min(pagination, pages) - 1) * 30, Math.min(pagination, pages) * 30);
  const lastCaseRun = (id: number) => runs.find(r => r.status !== 'running' && r.results.some(result => result.id === id));
  const saveProject = async (next: Project) => { const saved = await api.saveProject(next); const nextState = await api.state(); setState(nextState); return saved; };
  const openEditor = (item: TestCase | 'new' | 'import') => {
    setCaseError(''); setEditor(item);
    setDraftCase(typeof item === 'string' ? { name: '', steps: '', expected: '' } : { name: item.name, steps: item.steps, expected: item.expected });
  };
  const saveCase = async () => {
    if (!editor || savingCase) return;
    setCaseError(''); setSavingCase(true);
    try {
      if (!draftCase.name.trim()) throw new Error('请填写用例名称。');
      if (!draftCase.steps.trim() || !draftCase.expected.trim()) throw new Error('请填写操作步骤和预期结果。');
      const current = stateRef.current!.project;
      const adding = typeof editor === 'string';
      const item = { id: adding ? current.nextCaseId : editor.id, name: draftCase.name.trim(), steps: draftCase.steps.trim(), expected: draftCase.expected.trim() };
      await saveProject({
        ...current,
        cases: adding ? [...current.cases, item] : current.cases.map(c => c.id === item.id ? item : c),
        nextCaseId: adding ? item.id + 1 : current.nextCaseId
      });
      setEditor(undefined); notice(editor === 'import' ? '用例已导入' : '用例已保存');
    } catch (cause) { setCaseError(errorText(cause)); }
    finally { setSavingCase(false); }
  };
  const run = (ids: number[], kind: 'single' | 'batch', deviceIds: string[], packageName: string) => attempt(async () => {
    if (!ids.length) throw new Error('请先新增或生成测试用例。');
    if (!deviceIds.length) { setPage('devices'); throw new Error('请先选择已连接的 MuMu 实例。'); }
    if (!settings.model.model) { setPage('models'); throw new Error('请先配置支持图片输入的模型。'); }
    setStarting(true);
    try { const started = await api.startRun(ids, deviceIds, kind, packageName); setActiveRun(started); setRunOpen(true); } finally { setStarting(false); }
  });
  async function startWeakNetwork(ids: number[], deviceIds: string[], packageName: string, profile: WeakNetworkProfileId) {
    setStarting(true);
    try {
      const started = await api.startWeakNetwork(ids, deviceIds, packageName, profile);
      setActiveRun(previous => previous?.id === started.id ? previous : started);
    } finally { setStarting(false); }
  }
  const startDialogRun = (deviceId: string, packageName: string) => {
    if (!runTarget) return;
    const target = runTarget;
    setRunTarget(undefined);
    void run(target.ids, target.kind, [deviceId], packageName);
  };
  const saveRequirement = () => saveProject({ ...stateRef.current!.project, requirement, requirementName });
  const generate = () => attempt(async () => {
    if (!requirement.trim()) throw new Error('请导入需求文档，或在下方粘贴需求内容。');
    if (!settings.textModel?.model) { setGenerationOpen(false); setPage('models'); throw new Error('请先配置文本模型。'); }
    await saveRequirement(); setGenerating(true); generatingRef.current = true;
    try {
      const generated = await api.generate(requirement);
      const current = stateRef.current!.project;
      const cases = generated.map((item, index) => ({ ...item, id: current.nextCaseId + index }));
      await saveProject({ ...current, cases: [...current.cases, ...cases], nextCaseId: current.nextCaseId + cases.length });
      setGenerationOpen(false); notice(`已生成 ${cases.length} 条用例，已追加到列表`);
    } finally { setGenerating(false); generatingRef.current = false; }
  });
  const openPrompt = () => attempt(async () => { const next = await api.state(); setPrompt(next.prompt); setState(previous => previous ? { ...previous, prompt: next.prompt } : previous); setPromptOpen(true); });
  return <div className="app-shell">
    <aside id="workspace-navigation" aria-label="工作空间导航" aria-description={`点击空白处${sidebarCollapsed ? '展开' : '收起'}左侧栏；聚焦侧栏后也可按 Enter 或空格切换。`} tabIndex={0} className={`sidebar${sidebarCollapsed ? ' is-collapsed' : ''}`}
      onClick={event => { if (event.target instanceof Element && (event.target === event.currentTarget || event.target.matches('.sidebar-spacer, nav, .settings-subnav'))) setSidebarCollapsed(previous => !previous); }}
      onKeyDown={event => { if (event.target === event.currentTarget && ['Enter', ' '].includes(event.key)) { event.preventDefault(); setSidebarCollapsed(previous => !previous); } }}>
      <div className="brand" title={sidebarCollapsed ? 'Androider · 智能测试工作台' : undefined}><div className="brand-mark"><Layers3 size={23}/></div><div className="brand-copy"><strong>Androider</strong><small>智能测试工作台</small></div></div>
      <div className="nav-label">工作空间</div>
      <nav>
        <button aria-label="测试用例" title={sidebarCollapsed ? `测试用例 · ${project.cases.length} 条` : undefined} aria-current={page === 'cases' ? 'page' : undefined} className={`nav-item ${page === 'cases' ? 'active' : ''}`} onClick={() => setPage('cases')}><ClipboardList size={19}/><span>测试用例</span><span className="nav-count">{project.cases.length}</span></button>
        <button aria-label="录制回放" title={sidebarCollapsed ? "录制回放" : undefined} aria-current={page === "regression" ? "page" : undefined} className={"nav-item" + (page === "regression" ? " active" : "")} onClick={() => setPage("regression")}><RefreshCw size={19}/><span>录制回放</span></button>
        <button aria-label="版本差异" title={sidebarCollapsed ? '版本差异' : undefined} aria-current={page === 'apk-diff' ? 'page' : undefined} className={`nav-item ${page === 'apk-diff' ? 'active' : ''}`} onClick={() => setPage('apk-diff')}><GitCompareArrows size={19}/><span>版本差异</span></button>
        <button aria-label="安装升级" title={sidebarCollapsed ? '安装升级' : undefined} aria-current={page === 'installation' ? 'page' : undefined} className={`nav-item ${page === 'installation' ? 'active' : ''}`} onClick={() => setPage('installation')}><Download size={19}/><span>安装升级</span></button>
        <button aria-label="卸载应用" title={sidebarCollapsed ? '卸载应用' : undefined} aria-current={page === 'uninstall' ? 'page' : undefined} className={`nav-item ${page === 'uninstall' ? 'active' : ''}`} onClick={() => setPage('uninstall')}><Trash2 size={19}/><span>卸载应用</span></button>
        <button aria-label="安全扫描" title={sidebarCollapsed ? `安全扫描${securityRun ? ' · 扫描中' : ''}` : undefined} aria-current={page === 'security' ? 'page' : undefined} className={`nav-item ${page === 'security' ? 'active' : ''}`} onClick={() => setPage('security')}><ShieldAlert size={19}/><span>安全扫描</span>{securityRun && <span className="status-dot pulse"/>}</button>
        <button aria-label="探索测试" title={sidebarCollapsed ? `探索测试${explorationRun ? ' · 测试中' : ''}` : undefined} aria-current={page === 'exploration' ? 'page' : undefined} className={`nav-item ${page === 'exploration' ? 'active' : ''}`} onClick={() => setPage('exploration')}><Search size={19}/><span>探索测试</span>{explorationRun && <span className="status-dot pulse"/>}</button>
        <button aria-label="性能监控" title={sidebarCollapsed ? '性能监控' : undefined} aria-current={page === 'performance' ? 'page' : undefined} className={`nav-item ${page === 'performance' ? 'active' : ''}`} onClick={() => setPage('performance')}><Activity size={19}/><span>性能监控</span></button>
        <button aria-label="弱网测试" title={sidebarCollapsed ? '弱网测试' : undefined} aria-current={page === 'weak-network' ? 'page' : undefined} className={`nav-item ${page === 'weak-network' ? 'active' : ''}`} onClick={() => setPage('weak-network')}><Activity size={19}/><span>弱网测试</span>{weakNetworkRun?.status === 'running' && <span className="status-dot pulse"/>}</button>
        <button aria-label="页面对比" title={sidebarCollapsed ? '页面对比' : undefined} aria-current={page === 'visual' ? 'page' : undefined} className={`nav-item ${page === 'visual' ? 'active' : ''}`} onClick={() => setPage('visual')}><Images size={19}/><span>页面对比</span></button>
        <button aria-label="稳定性测试" title={sidebarCollapsed ? '稳定性测试' : undefined} aria-current={page === 'stability-loop' ? 'page' : undefined} className={`nav-item ${page === 'stability-loop' ? 'active' : ''}`} onClick={() => setPage('stability-loop')}><Activity size={19}/><span>稳定性测试</span></button>
        <button aria-label="代码扫描" title={sidebarCollapsed ? '代码扫描' : undefined} className="nav-item settings-parent" aria-expanded={codeScanExpanded}
          aria-controls="code-scan-navigation" onClick={() => setCodeScanExpanded(previous => !previous)}><Code2 size={19}/><span>代码扫描</span><ChevronDown size={15} className={codeScanExpanded ? 'settings-arrow' : 'settings-arrow collapsed'}/></button>
        {codeScanExpanded && <div id="code-scan-navigation" className="settings-subnav">{scanNavigation.map(item => <button key={item.id}
          aria-label={codeScanLabels[item.kind]} title={sidebarCollapsed ? codeScanLabels[item.kind] : undefined} aria-current={page === item.id ? 'page' : undefined}
          className={`nav-item subnav-item ${page === item.id ? 'active' : ''}`} onClick={() => setPage(item.id)}><item.icon size={16}/><span>{codeScanLabels[item.kind]}</span></button>)}</div>}
        <button aria-label="项目设置" title={sidebarCollapsed ? `项目设置 · ${settingsExpanded ? '收起' : '展开'}` : undefined} className="nav-item settings-parent" aria-expanded={settingsExpanded} aria-controls="settings-navigation" onClick={() => setSettingsExpanded(previous => !previous)}><Settings2 size={19}/><span>项目设置</span><ChevronDown size={15} className={settingsExpanded ? 'settings-arrow' : 'settings-arrow collapsed'}/></button>
        {settingsExpanded && <div id="settings-navigation" className="settings-subnav">{settingsNavigation.map(item => <button key={item.id} aria-label={item.label} title={sidebarCollapsed ? item.label : undefined} aria-current={page === item.id ? 'page' : undefined} className={`nav-item subnav-item ${page === item.id ? 'active' : ''}`} onClick={() => setPage(item.id)}><item.icon size={16}/><span>{item.label}</span></button>)}</div>}
      </nav>
      <div className="sidebar-spacer" title={`点击空白处${sidebarCollapsed ? '展开' : '收起'}左侧栏`}/>
      <button className="storage-button" aria-label="打开数据目录" title={sidebarCollapsed ? '打开数据目录' : undefined} onClick={() => void attempt(() => api.openData())}><FolderOpen size={16}/><span>打开数据目录</span><ArrowRight size={14}/></button>
      <div className="sidebar-foot"><span>Androider</span><span>v{ANDROIDER_VERSION}</span></div>
    </aside>
    <div className="workspace">
      <header className="topbar"><div className="topbar-left"><div className="breadcrumb">工作空间 <ChevronRight size={14}/>
        {settingsSection && <>项目设置 <ChevronRight size={14}/></>}{scanSection && <>代码扫描 <ChevronRight size={14}/></>}<span>{pageLabel}</span></div></div></header>
      {running && page !== 'weak-network' && <RunProgressBanner run={latestRun} onOpen={() => latestRun.weakNetwork ? setPage('weak-network') : setRunOpen(true)}/>}
      {explorationRun && <div className="run-banner stability-banner"><div className="run-banner-heading"><ShieldCheck size={16}/><strong>探索测试{explorationRun.status === 'starting' ? '准备中' : explorationRun.status === 'stopping' ? '停止并保存中' : '执行中'}</strong><span>{explorationRun.packageName} · {explorationRun.deviceId}</span><b>{explorationRun.steps} 个探索事件</b><button className="button" onClick={() => setPage('exploration')}>查看测试进度<ArrowRight size={13}/></button></div></div>}
      {securityRun && <div className="run-banner security-banner"><div className="run-banner-heading"><ShieldAlert size={16}/><strong>APK 安全扫描进行中</strong><span>{securityRun.fileName}</span><button className="button" onClick={() => setPage('security')}>查看扫描进度<ArrowRight size={13}/></button></div></div>}
      <main className="content">
      {(state.credentialWarnings || []).map(warning => <div key={warning} className="error-banner credential-warning" role="alert">{warning}<button className="text-link" onClick={() => setPage('models')}>前往模型配置</button></div>)}
      {state.database.config.enabled && !state.database.connected && state.database.error && <div className="error-banner credential-warning" role="alert">{state.database.error}<button className="text-link" onClick={() => setPage('database')}>前往数据库配置</button></div>}
      {scanSection && <CodeScanPage key={scanSection.kind} kind={scanSection.kind} configureGitLab={() => setPage('gitlab-config')} configureOcr={() => setPage('ocr-config')} configureModel={() => setPage('models')}/>}
      {page === 'gitlab-config' && <GitLabSettingsPage/>}
      {page === 'ocr-config' && <OcrSettingsPage/>}
      {page === 'cases' && <>
        {state.database.config.enabled && <div className="database-sync-strip"><span><Database size={14}/>{state.database.config.host} / {state.database.config.database}</span><button className="text-link" disabled={running} onClick={() => void attempt(async () => { const next = await api.databaseRefresh(); setState(next); setRequirement(next.project.requirement); setRequirementName(next.project.requirementName); setActiveRun(undefined); setSelectedCases([]); notice('已同步数据库中的最新用例和结果'); })}><RefreshCw size={13}/>同步数据</button></div>}
        <div className="page-heading"><div><div className="eyebrow">TEST CASES</div><h1>测试用例</h1><p>从需求到验证，让 AI 处理重复工作。</p></div><button className="button subtle" onClick={() => void openPrompt()}><FileCode2 size={17}/>生成提示词 <span className="tiny-badge">MD</span></button></div>
        <div className="overview-grid"><div className="stat-card"><span className="stat-icon purple"><ClipboardList size={21}/></span><div><span>测试用例</span><strong>{project.cases.length}<small>条</small></strong></div><span className="stat-note">随时编辑与新增</span></div><div className="stat-card"><span className="stat-icon blue"><MonitorSmartphone size={21}/></span><div><span>目标实例</span><strong>{readyDevices.length}<small>台</small></strong></div><button className="text-link stat-note" onClick={() => setPage('devices')}>管理连接 <ArrowRight size={13}/></button></div><div className="stat-card"><span className="stat-icon green"><CheckCircle2 size={21}/></span><div><span>最近批量通过</span><strong>{latestBatch ? latestBatch.results.filter(r => r.status === 'passed').length : '—'}<small>{latestBatch ? `/ ${latestBatch.results.length} 项` : '暂无运行'}</small></strong></div><span className="stat-note">每个实例独立验证</span></div></div>
        <section className="case-panel">
          <div className="panel-toolbar"><div className="toolbar-title"><h2>用例列表</h2><span className="count-pill">{project.cases.length}</span></div></div>
          <div className="list-controls">
            <div className="search-box"><Search size={17}/><input aria-label="搜索用例" placeholder="搜索编号、名称、操作步骤或预期结果" value={search} onChange={e => setSearch(e.target.value)}/>{search && <button aria-label="清除搜索" onClick={() => setSearch('')}><X size={14}/></button>}</div>
            <div className="button-group">
              {selectedCases.length > 0 && <button className="button" disabled={running || starting} onClick={() => setRunTarget({ ids: selectedCases, kind: 'batch' })}><Play size={14}/>执行选中 ({selectedCases.length})</button>}
              <button className="button report-button" disabled={!latestBatch} title="查看最近一次批量报告" onClick={() => latestBatch && void attempt(() => api.openReport(latestBatch.id))}><FileText size={16}/>查看报告</button>
              <button className="button primary" disabled={running || starting || !project.cases.length} onClick={() => void run(project.cases.map(c => c.id), 'batch', readyDevices.map(d => d.id), settings.packageName)}>{starting ? <Loader2 size={15} className="spin"/> : <Play size={15} fill="currentColor"/>}运行全部</button>
              <button className="button" onClick={() => openEditor('import')}><Upload size={16}/>导入用例</button>
              <button className="button primary" onClick={() => openEditor('new')}><Plus size={16}/>新增用例</button>
              <button className="button primary" onClick={() => setGenerationOpen(true)}><Sparkles size={16}/>AI 生成用例</button>
            </div>
          </div>
          <div className="table-wrap"><table className="case-table"><thead><tr><th className="select-col"><input type="checkbox" aria-label="选择全部可见用例" disabled={!filtered.length} checked={filtered.length > 0 && filtered.every(c => selectedCases.includes(c.id))} onChange={e => setSelectedCases(e.target.checked ? Array.from(new Set([...selectedCases, ...filtered.map(c => c.id)])) : selectedCases.filter(id => !filtered.some(c => c.id === id)))}/></th><th className="number-col">用例编号</th><th className="name-col">用例名称</th><th>操作步骤</th><th className="expected-col">预期结果</th><th className="status-col">执行状态</th><th className="action-col">操作</th></tr></thead><tbody>{visible.map(testCase => { const previousRun = lastCaseRun(testCase.id); const execution = caseExecutionStatus(testCase.id, runs, ordinaryActiveRun); return <tr key={testCase.id}><td><input type="checkbox" aria-label={`选择用例 ${testCase.id}`} checked={selectedCases.includes(testCase.id)} onChange={e => setSelectedCases(e.target.checked ? [...selectedCases, testCase.id] : selectedCases.filter(id => id !== testCase.id))}/></td><td><span className="case-number">{String(testCase.id).padStart(3, '0')}</span></td><td><div className="case-name">{testCase.name}</div></td><td><div className="cell-text">{testCase.steps}</div></td><td><div className="cell-text expected-text">{testCase.expected}</div></td><td><span className={`case-status ${execution.tone}`} title={execution.detail}>{execution.tone === 'running' && <Loader2 size={12} className="spin"/>}{execution.label}</span></td><td><div className="row-actions"><button disabled={running || starting} onClick={() => setRunTarget({ ids: [testCase.id], kind: 'single' })}><Play size={13}/>执行</button><button onClick={() => openEditor(testCase)}><Pencil size={13}/>修改</button><button className="danger" onClick={() => setDeleteCase(testCase)}><Trash2 size={13}/>删除</button><button disabled={!previousRun} onClick={() => previousRun && void attempt(() => api.openReport(previousRun.id, testCase.id))}><FileText size={13}/>查看报告</button></div></td></tr>; })}</tbody></table>{!filtered.length && <div className="empty-state"><div className="empty-art"><ClipboardList size={31}/><span><Sparkles size={13}/></span></div><h3>{search ? '没有找到匹配的用例' : '从第一条测试用例开始'}</h3><p>{search ? '试试其他关键词，或清除搜索。' : '导入需求文档，交给 AI 生成；也可以手工编写。'}</p>{!search && <button className="button primary" onClick={() => setGenerationOpen(true)}><Sparkles size={16}/>AI 生成用例<ArrowRight size={15}/></button>}</div>}</div>
          <div className="table-footer"><span>{selectedCases.length ? `已选择 ${selectedCases.length} 条` : `共 ${project.cases.length} 条用例`}{search && ` · 匹配 ${filtered.length} 条`}</span><div className="pagination"><span>每页 30 条</span><button aria-label="上一页" disabled={pagination <= 1} onClick={() => setPagination(pagination - 1)}><ChevronLeft size={16}/></button><span>{Math.min(pagination, pages)} / {pages}</span><button aria-label="下一页" disabled={pagination >= pages} onClick={() => setPagination(pagination + 1)}><ChevronRight size={16}/></button></div></div>
        </section>
        <div className="bottom-note"><span><FileCode2 size={15}/>提示词独立保存在 Markdown 文档中，修改后下次生成自动生效。</span>{latestRun && <button className="text-link" onClick={() => setRunOpen(true)}>{running ? <Loader2 size={14} className="spin"/> : <Activity size={14}/>} {running ? '查看执行进度' : '查看最近执行'}<ArrowRight size={13}/></button>}</div>
      </>}
      {page === 'visual' && <VisualComparisonPage cases={project.cases} devices={devices} preferredDevices={selectedDevices} preferredPackage={settings.packageName} busy={Boolean(running || explorationRun || securityRun?.deviceId)} configure={() => setPage('figma-config')}/>}
       {page === 'figma-config' && <FigmaConfigPage/>}
       {page === 'minio-config' && <MinioConfigPage/>}
       {page === 'regression' && <RegressionPage devices={devices} preferred={selectedDevices} devicesBusy={deviceBusy} refreshDevices={refreshDevices} configure={() => setPage('minio-config')}/>}
      <div hidden={page !== 'apk-diff'}><ApkDiffPage/></div>
      {page === 'installation' && <InstallationPage devices={devices} preferredDevices={selectedDevices} devicesBusy={deviceBusy} refreshDevices={refreshDevices} notice={notice}
        installing={installing} report={installationReport} onInstall={installOrUpgrade}/>}
      {page === 'uninstall' && <UninstallationPage devices={devices} preferredDevices={selectedDevices} devicesBusy={deviceBusy} refreshDevices={refreshDevices} notice={notice}
        uninstalling={uninstalling} report={uninstallReport} onUninstall={uninstallApplications}/>}
      {page === 'weak-network' && <WeakNetworkPage devices={devices} preferredDevices={selectedDevices} devicesBusy={deviceBusy}
        refreshDevices={refreshDevices} notice={notice} cases={project.cases} defaultPackage={settings.packageName}
        run={weakNetworkRun} runnerBusy={running || starting} onStart={startWeakNetwork}/>}
      {page === 'performance' && <PerformancePage devices={devices} devicesBusy={deviceBusy} refreshDevices={refreshDevices} preferredPackage={settings.packageName} notice={notice}/>}
      {page === 'exploration' && <ExplorationPage otherRunning={Boolean(securityRun?.deviceId)} devices={devices} devicesBusy={deviceBusy} refreshDevices={refreshDevices} preferredPackage={settings.packageName} notice={notice}/>}
      {page === 'stability-loop' && <StabilityLoopPage devices={devices} preferredDevices={selectedDevices} preferredPackage={settings.packageName} notice={notice}/>}
      {page === 'security' && <SecurityPage devices={devices} devicesBusy={deviceBusy} refreshDevices={refreshDevices} preferredPackage={settings.packageName} otherRunning={Boolean(running || explorationRun)} notice={notice} onConfigure={() => setPage('security-config')}/>}
      {page === 'security-config' && <SecurityConfigPage key="mobsf" running={Boolean(securityRun)} deploying={!!deploying.mobsf} deploymentRevision={deploymentRevisions.mobsf ?? 0} onDeploy={() => void deploy('mobsf')} notice={notice}/>}
      {page === 'models' && <ModelPage initial={settings} migration={state.modelMigration} onSave={async next => { const saved = await api.saveSettings(next); await refreshState(); return saved; }} notice={notice}/>}
      {page === 'devices' && <DevicePage devices={devices} selected={selectedDevices} setSelected={next => { autoSelectDevice.current = false; setSelectedDevices(next); }} busy={deviceBusy} connectionError={deviceError} refresh={refreshDevices} onDevices={updateDevices} settings={settings} saveSettings={async next => { const saved = await api.saveSettings(next); setState(previous => previous ? { ...previous, settings: saved } : previous); }} notice={notice} onImage={setImage}/>}
      {page === 'database' && <DatabasePage state={state} deploying={!!deploying.postgres} deploymentRevision={deploymentRevisions.postgres ?? 0} onDeploy={() => void deploy('postgres')} onState={next => { setState(next); setRequirement(next.project.requirement); setRequirementName(next.project.requirementName); setActiveRun(undefined); }} notice={notice}/>}
      </main>
    </div>
    {toast && <div role="status" className={`toast ${toast.error ? 'error' : ''}`}>{toast.error ? <XCircle size={19}/> : <CheckCircle2 size={19}/>}<span>{toast.text}</span><button aria-label="关闭提示" onClick={() => setToast(undefined)}><X size={16}/></button></div>}
    {editor && <Modal title={editor === 'import' ? '导入用例' : editor === 'new' ? '新增用例' : `修改用例 #${editor.id}`} subtitle={editor === 'import' ? undefined : `用例编号 ${typeof editor === 'string' ? project.nextCaseId : editor.id} · 保存后可直接执行`} onClose={() => { if (!savingCase) setEditor(undefined); }} footer={<><button className="button" disabled={savingCase} onClick={() => setEditor(undefined)}>取消</button><button className="button primary" disabled={savingCase} onClick={() => void saveCase()}><Check size={16}/>{editor === 'import' ? '确认导入' : '保存用例'}</button></>}><label className="field">用例名称 <span>*</span><input aria-label="用例名称" disabled={savingCase} autoFocus required maxLength={100} placeholder="例如：正确账号密码登录" value={draftCase.name} onChange={e => setDraftCase({ ...draftCase, name: e.target.value })}/></label><label className="field">操作步骤 <span>*</span><textarea aria-label="操作步骤" disabled={savingCase} rows={9} placeholder={'1. 打开应用并进入目标页面\n2. 点击指定按钮\n3. 输入测试数据并提交'} value={draftCase.steps} onChange={e => setDraftCase({ ...draftCase, steps: e.target.value })}/></label><label className="field">预期结果 <span>*</span><textarea aria-label="预期结果" disabled={savingCase} rows={4} placeholder="描述操作完成后界面上可以观察到的结果" value={draftCase.expected} onChange={e => setDraftCase({ ...draftCase, expected: e.target.value })}/></label>{caseError && <p className="error-banner" role="alert">{caseError}</p>}</Modal>}
    {deleteCase && <Modal title={`删除用例 #${deleteCase.id}`} subtitle="该用例将从列表中移除，其他用例编号保持不变。" onClose={() => setDeleteCase(undefined)} footer={<><button className="button" onClick={() => setDeleteCase(undefined)}>取消</button><button className="button danger-fill" onClick={() => void attempt(async () => { const current = stateRef.current!.project; await saveProject({ ...current, cases: current.cases.filter(c => c.id !== deleteCase.id) }); setSelectedCases(previous => previous.filter(id => id !== deleteCase.id)); setDeleteCase(undefined); notice('用例已删除'); })}>删除用例</button></>}><p className="case-name">{deleteCase.name}</p><p className="delete-preview">{deleteCase.steps}</p></Modal>}
    {generationOpen && <Modal wide title="AI 生成测试用例" subtitle="读取需求文档，生成可编辑、可执行的 UI 测试用例；生成结果追加到现有列表。" onClose={() => { if (!generatingRef.current) { void attempt(saveRequirement); setGenerationOpen(false); } }} footer={<><span className="footer-hint"><ShieldCheck size={14}/>需求将发送到你配置的文本模型</span>{generating ? <button className="button" onClick={() => void api.cancelGeneration()}>取消生成</button> : <><button className="button" onClick={() => { void attempt(saveRequirement); setGenerationOpen(false); }}>保存草稿</button><button className="button primary" onClick={() => void generate()}><Sparkles size={16}/>开始生成</button></>}</>}><div className="upload-strip"><div className="file-icon"><FileText size={25}/></div><div><strong>{requirementName || '导入需求文档'}</strong><p>支持 .txt、.md、.docx、文字版 .pdf · 最大 30 MB</p></div><button className="button" disabled={generating} onClick={() => void attempt(async () => { const result = await api.importRequirement(); if (result) { setRequirement(result.text); setRequirementName(result.name); } })}><Upload size={15}/>选择文档</button></div><label className="field">需求内容 <span className="field-right">{requirement.length.toLocaleString()} 字符</span><textarea className="requirement-editor" disabled={generating} rows={13} placeholder="也可以直接将需求内容粘贴到这里…" value={requirement} onChange={e => { setRequirement(e.target.value); if (!requirementName) setRequirementName('手工输入需求'); }}/></label>{generating && <div className="generation-progress"><Loader2 className="spin" size={18}/><div><strong>AI 正在阅读需求并编写用例…</strong><p>本地模型速度取决于硬件和文档长度，请稍候。</p></div></div>}</Modal>}
    {promptOpen && <Modal wide title="测试用例生成提示词" subtitle="这是实际使用的 Markdown 文件。你可以在这里修改，也可以用本地编辑器维护。" onClose={() => setPromptOpen(false)} footer={<><button className="button" onClick={() => void attempt(() => api.openPrompt())}><FolderOpen size={15}/>用本地编辑器打开</button><span className="spacer"/><button className="button primary" onClick={() => void attempt(async () => { await api.savePrompt(prompt); setPromptOpen(false); notice('提示词已保存，下次生成自动生效'); })}><Check size={16}/>保存提示词</button></>}><div className="path-note"><FileCode2 size={15}/>{state.promptPath}</div><textarea aria-label="生成提示词" className="code-editor" rows={20} value={prompt} onChange={e => setPrompt(e.target.value)}/></Modal>}
    {runTarget && <CaseRunDialog ids={runTarget.ids} kind={runTarget.kind} devices={devices} devicesBusy={deviceBusy} refreshDevices={refreshDevices} onClose={() => setRunTarget(undefined)} onStart={startDialogRun}/>}
    {runOpen && latestRun && <RunModal run={latestRun} onClose={() => setRunOpen(false)} onStop={() => void attempt(() => api.stopRun())} onReport={(id, deviceId) => void attempt(() => api.openReport(latestRun.id, id, deviceId))} onImage={(id, deviceId) => void attempt(async () => setImage({ title: `用例 #${id} · ${deviceId}`, src: await api.resultScreenshot(latestRun.id, id, deviceId) }))}/>}
    {image && <Modal title={image.title} onClose={() => setImage(undefined)}><div className="image-preview"><img alt={image.title} src={image.src}/></div></Modal>}
  </div>;
}

function CaseRunDialog({ ids, kind, devices, devicesBusy, refreshDevices, onClose, onStart }: {
  ids: number[]; kind: 'single' | 'batch'; devices: Device[]; devicesBusy: boolean;
  refreshDevices: () => Promise<void>; onClose: () => void; onStart: (deviceId: string, packageName: string) => void;
}) {
  const [deviceId, setDeviceId] = useState('');
  const [chosenPackage, setChosenPackage] = useState('');
  const online = devices.filter(device => device.state === 'device');
  const device = online.find(item => item.id === deviceId);
  const { applications, refresh } = useRegressionApplications(device?.id);
  const valid = applications?.items.some(app => app.packageName === chosenPackage);
  const hint = !device ? '' : applications?.error || (!applications ? '正在读取设备中的应用…'
    : !valid && chosenPackage ? '所选应用未安装在此实例中，请重新选择。'
    : !valid ? '请选择已安装的应用。' : '');
  const submit = () => { if (device && valid) onStart(device.id, chosenPackage); };
  return <Modal title={kind === 'single' ? '执行用例' : '执行选中用例'} subtitle={`共 ${ids.length} 条 · 选择 MuMu 实例与被测应用`} className="case-run-dialog" onClose={onClose}
    footer={<><button className="button" onClick={onClose}>取消</button><button className="button primary" disabled={!device || !valid} onClick={submit}><Play size={15}/>开始执行</button></>}>
    <form onSubmit={event => { event.preventDefault(); submit(); }}>
      <div className="regression-target-fields">
        <div className="regression-target-field">
          <label className="field">MuMu 实例<span className="required-mark" aria-hidden="true"> *</span><select aria-label="MuMu 实例" required autoFocus value={device?.id || ''} onChange={event => {
            setDeviceId(event.target.value); setChosenPackage(''); refresh();
          }}>
            <option value="">{online.length ? '请选择 MuMu 实例' : '没有在线的 MuMu 实例'}</option>
            {online.map(item => <option key={item.id} value={item.id}>{item.label || item.id} · {item.id}</option>)}
          </select></label>
          <button type="button" className="button regression-refresh" disabled={devicesBusy} aria-label="刷新设备" title="刷新设备" onClick={() => void refreshDevices()}><RefreshCw size={15} className={devicesBusy ? 'spin' : undefined}/></button>
        </div>
        <div className="regression-target-field">
          <PackagePicker key={device?.id} label="应用（APK 包名）" value={chosenPackage} apps={applications?.items || []} required
            disabled={!device || !applications} loading={Boolean(device && !applications)} onChange={setChosenPackage}/>
          <button type="button" className="button regression-refresh" disabled={!applications} aria-label="刷新应用" title="刷新应用" onClick={refresh}><RefreshCw size={15}/></button>
        </div>
      </div>
      {hint && <p className="regression-target-hint" role="status" data-error={Boolean(applications?.error)}>{hint}</p>}
    </form>
  </Modal>;
}

function DevicePage({ devices, selected, setSelected, busy, connectionError, refresh, onDevices, settings, saveSettings, notice, onImage }: { devices: Device[]; selected: string[]; setSelected: React.Dispatch<React.SetStateAction<string[]>>; busy: boolean; connectionError: string; refresh: () => Promise<void>; onDevices: (devices: Device[]) => void; settings: Settings; saveSettings: (settings: Settings) => Promise<void>; notice: (text: string, error?: boolean) => void; onImage: (image: { title: string; src: string }) => void }) {
  const [address, setAddress] = useState('127.0.0.1:16384');
  const [connecting, setConnecting] = useState(false);
  const [instances, setInstances] = useState<MumuInstanceInfo[]>();
  const [instanceError, setInstanceError] = useState('');
  const [powerChanges, setPowerChanges] = useState<Partial<Record<string, 'starting' | 'stopping'>>>({});
  const instanceRequest = useRef<Promise<void> | null>(null);
  const [snapshotBusy, setSnapshotBusy] = useState('');
  const [logsDevice, setLogsDevice] = useState<Device>();
  const [draft, setDraft] = useState(settings);
  const settingsApps = useInstalledApps(devices, selected);

  function refreshInstances() {
    instanceRequest.current ??= api.mumuInstances().then(found => {
      setInstances(found);
      setInstanceError('');
    }).catch(error => setInstanceError(errorText(error))).finally(() => { instanceRequest.current = null; });
    return instanceRequest.current;
  }

  useEffect(() => {
    void refreshInstances();
    const timer = setInterval(() => void refreshInstances(), 5000);
    return () => clearInterval(timer);
  }, []);

  async function changePower(instance: MumuInstanceInfo, poweredOn: boolean) {
    setPowerChanges(previous => ({ ...previous, [instance.index]: poweredOn ? 'starting' : 'stopping' }));
    try { await api.setMumuPower(instance.index, poweredOn); }
    catch (error) { notice(errorText(error), true); }
    finally {
      await instanceRequest.current;
      await Promise.all([refreshInstances(), refresh()]);
      setPowerChanges(previous => ({ ...previous, [instance.index]: undefined }));
    }
  }

  const byDevice = new Map<string, MumuInstanceInfo>();
  for (const instance of instances ?? []) {
    const matches = instance.addresses.map(address => findDevice(devices, address));
    const device = matches.find(match => match?.state === 'device') ?? matches.find(Boolean);
    if (device && (!byDevice.has(device.id) || byDevice.get(device.id)?.state === 'stopped')) byDevice.set(device.id, instance);
  }
  const paired = new Set(byDevice.values());
  const cards = [
    ...devices.map(device => {
      const instance = byDevice.get(device.id);
      return { instance, device: instance?.state === 'stopped' ? undefined : device };
    }),
    ...(instances ?? []).filter(instance => !paired.has(instance)).map(instance => ({ instance, device: undefined }))
  ].map(card => {
    const powerChange = card.instance ? powerChanges[card.instance.index] : undefined;
    return { ...card, powerChange, ready: card.device?.state === 'device' && powerChange !== 'stopping' };
  }).sort((left, right) => Number(right.ready) - Number(left.ready));
  const selectedCount = cards.filter(card => card.ready && card.device && selected.includes(card.device.id)).length;
  return <>
    <div className="page-heading"><div><div className="eyebrow">EMULATOR CONNECTIONS</div><h1>模拟器配置</h1><p>管理 MuMu 多开实例，并发验证不同机型。</p></div><button className="button primary" disabled={busy} onClick={() => void Promise.all([refresh(), refreshInstances()])}><RefreshCw size={16} className={busy ? 'spin' : ''}/>检测模拟器</button></div>
    <div className="info-banner"><MonitorSmartphone size={20}/><div><strong>在实例卡片上启动或关机</strong><p>实例启动后会自动连接 ADB，已连接的实例优先显示。</p></div><span className="tag">已内置 ADB</span></div>
    {connectionError && <p className="error-text" role="status">{connectionError}</p>}
    {instanceError && <p className="error-text" role="status">无法读取 MuMu 实例列表。{instanceError}</p>}
    {devices.some(device => device.state === 'unauthorized') && <p className="error-text" role="status">请在待授权的 MuMu 实例中确认“允许 USB 调试”，Androider 会自动重连。</p>}
    <section className="devices-section"><div className="section-heading"><h2>模拟器实例 <span className="count-pill">{cards.length}</span></h2><span>{selectedCount} 台已选中 · 每台执行完整的所选用例</span></div>
      <div className="device-grid">{cards.map(({ device, instance, ready, powerChange }) => {
        const label = instance?.name ?? device?.label;
        const selectedCard = device ? selected.includes(device.id) : false;
        const start = instance?.state === 'stopped';
        const status = ready ? '已连接' : device?.state === 'unauthorized' ? '待授权' : device ? '离线'
          : instance?.state === 'running' ? '等待连接' : start ? '未启动' : '启动中';
        return <article key={instance ? `mumu-${instance.index}` : device?.id} className={`device-card${selectedCard ? ' selected' : ''}`}>
          <label className="device-card-top"><span className="device-icon"><MonitorSmartphone size={29}/></span>
            {device && <input type="checkbox" aria-label={`选择实例 ${device.id}`} disabled={!ready} checked={selectedCard} onChange={e => setSelected(previous => e.target.checked ? [...previous, device.id] : previous.filter(id => id !== device.id))}/>}
          </label>
          <h3>{label}</h3>
          {device && instance && device.label !== label && <p className="device-model">{device.label}</p>}
          <code>{device?.id ?? (instance && `实例 ${instance.index}${instance.androidVersion ? ` · Android ${instance.androidVersion}` : ''}`)}</code>
          <div className="device-card-bottom">
            <span className={`device-state${ready ? ' online' : ''}`}><span/>{powerChange === 'starting' ? '启动中' : powerChange === 'stopping' ? '关机中' : status}</span>
            <div className="device-card-actions">
              {device && <>
                <button className="text-link" disabled={!ready || !!snapshotBusy} onClick={() => { setSnapshotBusy(device.id); api.screenshot(device.id).then(src => onImage({ title: `实时截图 · ${device.id}`, src })).catch(error => notice(errorText(error), true)).finally(() => setSnapshotBusy('')); }}>{snapshotBusy === device.id ? <Loader2 size={14} className="spin"/> : <MonitorSmartphone size={14}/>}查看截图</button>
                <button className="text-link" disabled={!ready} onClick={() => setLogsDevice(device)}><FileText size={14}/>查看运行日志</button>
              </>}
              {instance && <button className="text-link" disabled={Boolean(powerChange)} onClick={() => void changePower(instance, start)}>
                {powerChange ? <Loader2 size={14} className="spin"/> : start ? <Play size={14}/> : <Power size={14}/>} {start ? '启动模拟器' : '关闭模拟器'}
              </button>}
            </div>
          </div>
        </article>;
      })}</div>
      {!cards.length && <div className="device-empty"><MonitorSmartphone size={35}/><h3>{busy || (!instances && !instanceError) ? '正在检测 MuMu 实例…' : '未检测到模拟器实例'}</h3><p>可在 MuMu 中新建实例，或在下方填写本机 ADB 地址。</p></div>}
    </section>
    <section className="config-card manual-connect"><div><h2>手工连接实例</h2><p>自动检测未找到时，填写 MuMu 实例的本机 ADB 地址。</p></div><div className="input-with-button"><input aria-label="ADB 地址" value={address} onChange={e => setAddress(e.target.value)} placeholder="127.0.0.1:16384"/><button className="button" disabled={connecting} onClick={() => { setConnecting(true); api.connect(address).then(found => { onDevices(found); const target = findDevice(found, address); if (target?.state === 'device') { setSelected(previous => selectedDeviceIds(found, [...previous, target.id])); notice('实例已连接并选中'); } }).catch(error => notice(errorText(error), true)).finally(() => setConnecting(false)); }}>{connecting ? <Loader2 size={15} className="spin"/> : <PlugZap size={15}/>}连接实例</button></div></section>
    <section className="config-card execution-config"><header><span className="stat-icon purple"><Layers3 size={21}/></span><div><h2>执行设置</h2><p>多实例并行，同一实例内按用例顺序执行。</p></div></header><div className="execution-fields"><label className="field">最大并发实例数<input type="number" min={1} max={16} aria-label="最大并发实例数" value={draft.maxConcurrency} onChange={e => setDraft({ ...draft, maxConcurrency: Number(e.target.value) })}/><small>本地模型算力有限时可调低，范围 1–16。</small></label><label className="field">单条用例超时（秒）<input type="number" min={30} max={3600} value={draft.caseTimeout} onChange={e => setDraft({ ...draft, caseTimeout: Number(e.target.value) })}/><small>超时会终止该条用例，范围 30–3600。</small></label><div className="field"><PackagePicker label="应用包名（可选）" fieldLabel="应用包名（可选）" apps={settingsApps.apps} loading={settingsApps.loading} value={draft.packageName} onChange={name => setDraft({ ...draft, packageName: name })} clearable hint="从已安装应用中选择或输入包名；每条用例开始时自动打开应用。"/></div></div><footer><label className="checkbox-label"><input type="checkbox" checked={draft.continueOnFailure} onChange={e => setDraft({ ...draft, continueOnFailure: e.target.checked })}/>用例失败后继续执行该实例的后续用例</label><button className="button primary" onClick={() => void saveSettings({ ...settings, maxConcurrency: draft.maxConcurrency, caseTimeout: draft.caseTimeout, packageName: draft.packageName, continueOnFailure: draft.continueOnFailure }).then(() => notice('执行设置已保存')).catch(error => notice(errorText(error), true))}><Check size={16}/>保存执行设置</button></footer></section>
    {logsDevice && <Modal wide title="实例运行日志" subtitle={`${logsDevice.label} · ${logsDevice.id} · Android 运行日志`} onClose={() => setLogsDevice(undefined)} footer={<button className="button" onClick={() => setLogsDevice(undefined)}>关闭日志</button>}><DeviceLogs key={logsDevice.id} deviceId={logsDevice.id}/></Modal>}
  </>;
}

function RunModal({ run, onClose, onStop, onReport, onImage }: { run: Run; onClose: () => void; onStop: () => void; onReport: (id?: number, deviceId?: string) => void; onImage: (id: number, deviceId: string) => void }) {
  const [tab, setTab] = useState('results');
  const logRef = useRef<HTMLPreElement>(null);
  const followLogs = useRef(true);
  useEffect(() => {
    if (tab === 'logs' && followLogs.current && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [tab, run.logs]);
  return <Modal wide title={run.status === 'running' ? '正在执行测试' : '最近一次执行'} subtitle={`${formatTime(run.startedAt)} · ${run.deviceIds.length} 个实例 · ${run.results.length} 项执行任务`} onClose={onClose} footer={<>
    <span className="footer-hint">{run.status === 'running' ? '收起窗口后测试继续，可随时查看进度' : '仅保留最近报告，旧文件自动清理'}</span>
    {run.status === 'running' ? <><button className="button" onClick={onClose}>收起</button><button className="button danger-fill" onClick={onStop}><Square size={14} fill="currentColor"/>停止全部</button></> : <button className="button primary" onClick={() => onReport()}><FileText size={16}/>查看报告</button>}
  </>}>
    <RunProgressSummary run={run} status={statusText[run.status]}/>
    <div className="tabs"><button className={tab === 'results' ? 'selected' : ''} onClick={() => setTab('results')}>执行结果</button><button className={tab === 'logs' ? 'selected' : ''} onClick={() => { followLogs.current = true; setTab('logs'); }}>实时日志</button></div>
    {(run.error || run.persistenceWarning) && <div className="error-banner" role="alert">{[run.error, run.persistenceWarning].filter(Boolean).join(' ')}</div>}
    {run.persistenceNotice && <div className="connection-reply" role="status"><Check size={15}/><span>{run.persistenceNotice}</span></div>}
    {tab === 'results' ? <div className="result-list">{run.results.map(result => <div className="result-row" key={`${result.deviceId}-${result.id}`}>
      <span className={`result-icon ${result.status}`}>{result.status === 'running' ? <Loader2 size={18} className="spin"/> : result.status === 'passed' ? <CheckCircle2 size={18}/> : result.status === 'failed' ? <XCircle size={18}/> : <ClipboardList size={18}/>}</span>
      <div className="result-description"><strong>用例 #{result.id} · {result.name || `用例 ${result.id}`}<code>{result.deviceId}</code></strong><p className={result.error ? 'error-text' : result.status === 'running' ? 'current-activity' : ''}>{result.error || (result.status === 'running' ? currentActivity(result) : result.steps.split('\n')[0])}</p></div>
      <span className={`result-label ${result.status}`}>{statusText[result.status]}</span>
      {result.screenshot && <button className="text-link" onClick={() => onImage(result.id, result.deviceId)}>截图</button>}
      {result.report && <button className="text-link" onClick={() => onReport(result.id, result.deviceId)}>Midscene 报告</button>}
    </div>)}</div> : <pre ref={logRef} className="log-view" onScroll={event => { const element = event.currentTarget; followLogs.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40; }}>{run.logs.join('\n') || '等待执行日志…'}</pre>}
  </Modal>;
}

createRoot(document.getElementById('root')!).render(<App/>);
