import { atomicWrite } from './atomic-write';
import { app, BrowserWindow, ipcMain, dialog, shell, Menu } from 'electron';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { Store } from './store';
import { Runner } from './runner';
import { Database, defaultDatabaseConfig, sameDatabaseTarget } from './database';
import { PerformanceMonitor } from './performance';
import { StabilityRunner, validateStabilityOptions } from './stability';
import { StabilityLoops, validateStabilityLoop } from './stability-loop';
import { renderStabilityLoopReport } from './stability-loop-report';
import { loopNativeReportLabel, type StabilityLoopInput } from '../shared/stability-loop';
import { StabilityRules } from './stability-rules';
import { SecurityScanner } from './security';
import { SecurityConfiguration } from './security-config';
import { figmaFrame, figmaPng } from './figma';
import { FigmaConfiguration } from './figma-config';
import { fetchDesignInfo } from './visual-analysis';
import { ServiceConnections } from './service-connections';
import { VisualComparisons } from './visual-comparison';
import { deployLocalService, localMobsfUrl, localMinioUrl, type LocalService } from './local-services';
import { MinioConfiguration, minioStorage } from './minio-config';
import { CodeScans } from './code-scans';
import { dockerContexts, normalizeOcrSettings } from './code-scan-docker';
import { codeScanDocument } from './code-scan-export';
import { gitLabUrl } from './gitlab';
import { codeScanLabels, codeScanSourceUrl } from '../shared/code-scan';
import { Regressions } from './regression';
import { ApkDiff } from './apk-diff';
import type { ApkDiffInput } from '../shared/apk-diff';
import { installedApplications, validatePackageName } from './performance-probe';
import { withMumuModels } from './mumu-models';
import { listMumuInstances, readMumuInstances, setMumuPower } from './mumu-ports';
import { restoreTestLabForwarding } from './testlab-connection';
import { retainedRuns, cleanOldReports, renderWeakNetworkReport, writeReports } from './reports';
import { validateCases, validateProject, validateModelConfig, redact } from './domain';
import { generateCases, listModels, testModelConnection } from './models';
import { deployLmStudioModel, stopLmStudioModel } from './lm-studio-deploy';
import type { LmStudioDeployProgress, ModelKind, WorkspaceModel } from '../shared/model-config';
import { readRequirement } from './documents';
import { prepareRuntimeProfile } from './profile';
import { legacyDataDirectory, legacyDataOverride, migrateLegacyProfile } from './legacy';
import { adbCommand, discoverDevices, listDevices, readDeviceLogs, screenshot, stopFallbackAdbServer, validateAddress } from './adb';
import { renderUninstallReport, uninstallAndVerify } from './uninstall';
import { installAndVerify, readInstalledVersion, renderInstallationReport } from './installation';
import { readApkManifest } from './apk-manifest';
import { installationAction, type InstallationApk, type InstallationPreview, type InstallationReport, type InstallationResult, type InstalledVersion } from '../shared/installation';
import type { UninstallDeviceResult, UninstallReport } from '../shared/uninstall';
import { findDevice, selectedDeviceIds } from '../shared/devices';
import type { Device, SecurityRuntimeInput, Settings, TestCase } from '../shared/types';
import { weakNetworkProfiles, type WeakNetworkProfile, type WeakNetworkRun } from '../shared/weak-network';

app.setName('Androider');
let win: BrowserWindow;
let store: Store;
let runner: Runner;
let database: Database;
let performanceMonitor: PerformanceMonitor;
let stabilityRunner: StabilityRunner;
let stabilityLoops: StabilityLoops;
let stabilityRules: StabilityRules;
let securityScanner: SecurityScanner;
let securityConfiguration: SecurityConfiguration;
let figmaConfiguration: FigmaConfiguration;
let serviceConnections: ServiceConnections;
let visualComparisons: VisualComparisons;
let minioConfiguration: MinioConfiguration;
let regressions: Regressions;
let codeScans: CodeScans;
let generation: AbortController | undefined;
let closing = false;
const deploying = new Set<LocalService>();
let installationApk: { info: InstallationApk; file: string; modified: number } | undefined;
let installationPreview: InstallationPreview | undefined;
let installationPreviewRequest: string | undefined;
let installationInProgress = false;
let lastInstallationReport: InstallationReport | undefined;
let uninstallInProgress = false;
let lastUninstallReport: UninstallReport | undefined;
const packageOperations = new Set<string>();
const adbPath = app.isPackaged ? path.join(process.resourcesPath, 'platform-tools', 'adb.exe') : path.join(__dirname, '..', 'tools', 'platform-tools', 'adb.exe');

function resolveDataPath() {
  const override = process.env.ANDROIDER_DATA_DIR || legacyDataOverride(process.env);
  if (override) return path.resolve(override);
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  if (portableDir) {
    try {
      const data = path.join(portableDir, 'Androider-data');
      migrateLegacyProfile(legacyDataDirectory(portableDir, true), data);
      fs.mkdirSync(data, { recursive: true }); fs.accessSync(data, fs.constants.W_OK); return data;
    } catch { /* Use the per-user directory when the executable folder is read-only. */ }
  }
  const data = path.join(app.getPath('appData'), 'Androider');
  migrateLegacyProfile(legacyDataDirectory(app.getPath('appData')), data);
  return data;
}
const dataPath = resolveDataPath();
const apkDiff = new ApkDiff(app.isPackaged ? path.join(process.resourcesPath, 'apk-diff-runtime') : path.join(__dirname, '..', 'tools', 'apk-diff-runtime'));
const runtimePath = prepareRuntimeProfile(dataPath, app.getPath('userData'), [legacyDataDirectory(app.getPath('appData'))]);
app.setPath('userData', runtimePath);
app.setPath('sessionData', runtimePath);
function handle(name: string, fn: (...args: any[]) => any) {
  ipcMain.handle(name, async (event, ...args) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error('请求来源无效。');
    try { return await fn(...args); }
    catch (error: any) { throw new Error(redact(error?.message || String(error), [store.settings.model.apiKey, store.settings.textModel?.apiKey,
      database.config.password, securityConfiguration?.value.apiKey, figmaConfiguration?.token, codeScans?.gitlab.reveal()].filter((key): key is string => Boolean(key)))); }
  });
}
function assertDevice(id: string) {
  if (typeof id !== 'string' || !/^(?:[\w.:-]+|\[::1\]:\d{1,5})$/.test(id)) throw new Error('设备 ID 无效。');
}

async function connectedDevice(id: string) {
  assertDevice(id);
  const device = findDevice(await listDevices(adbPath), id);
  if (device?.state !== 'device') throw new Error('实例未连接，请刷新实例列表后重试。');
  return device;
}

async function discoverWorkspaceDevices(address?: string) {
  const found = await discoverDevices(adbPath, address);
  const [devices] = await Promise.all([withMumuModels(found), restoreTestLabForwarding(adbPath, found)]);
  return devices;
}

function checkPackageOperation(device: Device) {
  if ([...packageOperations].some(id => findDevice([device], id))) throw new Error('所选实例正在安装、升级或卸载应用，请等待操作完成。');
  if (regressions.isUsingDevice(device)) throw new Error('所选实例正在录制或回放回归脚本，请等待结束后再操作。');
  if (stabilityLoops.isUsingDevice(device)) throw new Error('所选实例正在运行稳定性测试，请等待结束后再操作。');
}

function checkNoActiveExploration() {
  if (securityScanner.activeDevice) throw new Error('安全扫描正在运行，请先停止或等待结束。');
  if (stabilityRunner.active) throw new Error('探索测试正在运行，请先停止或等待结束，再执行测试用例。');
}

function savedStabilityRule(packageName: string) {
  validatePackageName(packageName);
  const saved = stabilityRules.read(packageName);
  if (saved !== undefined) return saved;
  const previous = stabilityRunner.state().sessions.find(item => !item.purpose && item.packageName === packageName && item.options.script);
  const script = previous && stabilityRunner.read(previous.id).options.script;
  return script ? stabilityRules.save(packageName, script) : null;
}

async function withPackageOperation<T>(id: string, action: (device: Device) => Promise<T>) {
  const device = await connectedDevice(id);
  checkPackageOperation(device);
  const stability = stabilityRunner.active;
  const securityDevice = securityScanner.activeDevice;
  if (runner.active?.deviceIds.some(id => findDevice([device], id)) || (stability && findDevice([device], stability.deviceId)) || (securityDevice && findDevice([device], securityDevice))) {
    throw new Error('所选实例正在执行测试，请等待测试结束后再操作。');
  }
  packageOperations.add(device.id);
  try { return await action(device); }
  finally { packageOperations.delete(device.id); }
}
function safeResultFile(file: string) {
  const resolved = path.resolve(file);
  const root = path.resolve(store.dataPath, 'reports') + path.sep;
  if (!resolved.startsWith(root) || !fs.existsSync(resolved)) throw new Error('报告或截图文件不存在。');
  return resolved;
}

function runnableCase(id: number): TestCase {
  const testCase = store.project.cases.find(item => item.id === id);
  if (!testCase?.steps.trim() || !testCase.expected.trim()) throw new Error(`用例 #${id} 不存在或内容为空。`);
  if (/执行前请替换/.test(testCase.steps)) throw new Error(`用例 #${id} 含有“执行前请替换”，请先补充真实测试数据再执行。`);
  return structuredClone(testCase);
}

function checkWorkspaceModel() {
  if (!store.settings.model.model) throw new Error('请先在模型配置中选择支持图片输入的模型。');
}

function checkDeployment(service: LocalService) {
  if (deploying.has(service)) throw new Error('正在部署本机服务，请等待部署完成。');
}

async function withDeployment<T>(service: LocalService, operation: () => Promise<T>) {
  checkDeployment(service);
  deploying.add(service);
  try { return await operation(); }
  finally { deploying.delete(service); }
}

function deploymentPaths() {
  return {
    resources: app.isPackaged ? path.join(process.resourcesPath, 'security-service') : path.join(__dirname, '..'),
    // Keep Compose and the PostgreSQL bind mount available after a portable EXE exits.
    directory: path.join(app.getPath('appData'), 'Androider', 'local-services')
  };
}

async function deployMobsf() {
  if (securityScanner.state().activeId) throw new Error('请等待当前扫描完成后再部署服务。');
  return withDeployment('mobsf', async () => {
    const baseUrl = localMobsfUrl;
    const apiKey = await deployLocalService('mobsf', {
      ...deploymentPaths(),
      savedSecret: securityConfiguration.value.baseUrl === baseUrl ? securityConfiguration.value.apiKey : undefined,
      probe: apiKey => securityScanner.test({ baseUrl, apiKey })
    });
    const saved = securityConfiguration.save({ baseUrl, apiKey });
    return saved;
  });
}

function buildDesignProvider(link: string): import('./visual-comparison').DesignProvider {
  if (/^https:\/\/(www\.)?figma\.com\//i.test(link)) {
    if (!figmaConfiguration.token) throw new Error('请先配置 Figma 访问令牌。');
    const frame = figmaFrame(link);
    const token = figmaConfiguration.token;
    return {
      source: 'figma', link: frame.link, secrets: [token],
      load: async signal => {
        const info = await fetchDesignInfo(frame.fileKey, frame.nodeId, token, signal);
        const png = await figmaPng(frame, token, signal, { version: info.version, useAbsoluteBounds: true });
        return { png, info };
      }
    };
  }
  throw new Error('请输入 Figma 画板链接。');
}

function registerIpc() {
  handle('gitlab:state', () => codeScans.gitlab.state());
  handle('gitlab:save', input => codeScans.gitlab.save(input));
  handle('gitlab:test', input => codeScans.gitlab.test(input));
  handle('gitlab:token', () => codeScans.gitlab.reveal());
  handle('gitlab:clear', () => codeScans.gitlab.clearToken());
  handle('ocr:state', () => codeScans.ocr.state());
  handle('ocr:save', input => codeScans.ocr.save(input));
  handle('ocr:test', input => codeScans.testOcr(normalizeOcrSettings(input)));
  handle('ocr:contexts', dockerContexts);
  handle('ocr:pick-ssh-key', async () => {
    const selected = await dialog.showOpenDialog(win, {
      title: '选择 SSH 私钥文件', properties: ['openFile'],
      filters: [{ name: 'SSH 私钥', extensions: ['', 'pem', 'key', 'txt'] }, { name: '所有文件', extensions: ['*'] }]
    });
    if (selected.canceled) return null;
    const file = selected.filePaths[0];
    const content = fs.readFileSync(file, 'utf8');
    if (content.length > 64 * 1024 || !/-----BEGIN (?:OPENSSH |RSA |EC |DSA |ENCRYPTED )?PRIVATE KEY-----/.test(content)) {
      throw new Error('所选文件不是有效的 OpenSSH 私钥（未找到 PRIVATE KEY 标记）。');
    }
    return file;
  });
  handle('ocr:deploy', input => codeScans.deployOcr(normalizeOcrSettings(input)));
  handle('ocr:deploy-service', () => codeScans.deployService());
  handle('code-scan:environment', () => codeScans.environment());
  handle('code-scan:list', kind => codeScans.list(kind));
  handle('code-scan:create', input => codeScans.create(input));
  handle('code-scan:start', id => codeScans.start(id));
  handle('code-scan:stop', id => codeScans.stop(id));
  handle('code-scan:cleanup', id => codeScans.retryCleanup(id));
  handle('code-scan:delete', id => codeScans.delete(id));
  handle('code-scan:report', id => codeScans.report(id).report);
  handle('code-scan:open-target', id => shell.openExternal(gitLabUrl(codeScans.target(id)).href));
  handle('code-scan:open-finding', (id, index) => {
    const { row, report } = codeScans.report(id);
    const finding = Number.isSafeInteger(index) ? report.findings[index] : undefined;
    const source = finding && codeScanSourceUrl(row, finding);
    if (!source) throw new Error('这条发现没有可查看的源码位置。');
    return shell.openExternal(gitLabUrl(source).href);
  });
  handle('code-scan:export', async id => {
    const { row, report } = codeScans.report(id);
    const selection = await dialog.showSaveDialog(win, {
      title: '下载代码扫描报告', defaultPath: `${codeScanLabels[row.input.kind]}-${row.id.slice(0, 8)}.docx`,
      filters: [{ name: 'Word 文档', extensions: ['docx'] }]
    });
    if (selection.canceled || !selection.filePath) return null;
    await fs.promises.writeFile(selection.filePath, await codeScanDocument(row, report));
    return selection.filePath;
  });
  handle('apk-diff:state', () => apkDiff.state());
  handle('apk-diff:pick', async (input: ApkDiffInput) => {
    if (!['baseline', 'target', 'baselineMapping', 'targetMapping'].includes(input)) throw new Error('无法识别 APK 对比文件类型。');
    const mapping = input === 'baselineMapping' || input === 'targetMapping';
    const selected = await dialog.showOpenDialog(win, {
      title: input === 'baseline' ? '选择基准 APK' : input === 'target' ? '选择新版 APK' : '选择混淆映射文件',
      properties: ['openFile'], filters: [{ name: mapping ? '混淆映射' : 'Android APK', extensions: [mapping ? 'txt' : 'apk'] }]
    });
    return selected.canceled ? null : apkDiff.select(input, selected.filePaths[0]);
  });
  handle('apk-diff:clear', (input: ApkDiffInput) => apkDiff.clear(input));
  handle('apk-diff:compare', () => apkDiff.compare());
  handle('apk-diff:cancel', () => apkDiff.cancel());
  handle('apk-diff:method', (id, index, format) => apkDiff.evidence(id, index, format));
  handle('apk-diff:export', async (id: string) => {
    const selected = await dialog.showSaveDialog(win, {
      title: '下载差异报告', defaultPath: 'APK-版本差异.html', filters: [{ name: 'HTML 报告', extensions: ['html'] }]
    });
    if (selected.canceled || !selected.filePath) return false;
    await apkDiff.export(id, selected.filePath);
    return true;
  });
  handle('minio:state', includeSecret => minioConfiguration.state(includeSecret === true));
  handle('minio:save', config => {
    checkDeployment('minio');
    return minioConfiguration.save(config, true);
  });
  handle('minio:test', async config => {
    const target = minioConfiguration.resolve(config);
    try { await minioStorage(target).probe(); }
    catch (error) { throw new Error(redact(String((error as Error)?.message || error), [target.secretKey])); }
  });
  handle('minio:deploy', () => withDeployment('minio', async () => {
    const current = minioConfiguration.current();
    const local = { endpoint: localMinioUrl, bucket: 'androider', prefix: 'regression', accessKey: 'androider' };
    const secretKey = await deployLocalService('minio', {
      ...deploymentPaths(),
      savedSecret: current.endpoint === local.endpoint ? current.secretKey : undefined,
      probe: async secretKey => {
        const storage = minioStorage({ ...local, secretKey });
        await storage.ensureBucket();
        await storage.probe();
      }
    });
    return minioConfiguration.save({ ...local, secretKey }, true);
  }));
  handle('regression:state', () => regressions.state());
  const regressionDevice = async (id: string, packageName: string) => {
    validatePackageName(packageName);
    const device = await connectedDevice(id);
    if (!(await installedApplications(adbPath, device.id)).some(app => app.packageName === packageName)) throw new Error('所选应用未安装在当前设备中。');
    checkNoActiveExploration();
    checkPackageOperation(device);
    if (runner.active?.deviceIds.some(id => findDevice([device], id)) || visualComparisons.activeId) throw new Error('测试正在使用所选实例，请等待结束后再操作。');
    return device;
  };
  handle('regression:record', async (id, packageName) => regressions.record(await regressionDevice(id, packageName), packageName));
  handle('regression:frame', id => regressions.frame(id));
  handle('regression:input', (id, input) => regressions.input(id, input));
  handle('regression:finish-recording', (id, name) => regressions.finishRecording(id, name));
  handle('regression:cancel-recording', id => regressions.cancelRecording(id));
  handle('regression:retry', id => regressions.retryUpload(id));
  handle('regression:delete', id => regressions.delete(id));
  handle('regression:rename', (id, name) => regressions.rename(id, name));
  handle('regression:yaml', id => regressions.yaml(id));
  handle('regression:save', (id, yaml, revision) => regressions.save(id, yaml, revision));
  handle('regression:run', async (id, device, packageName) => regressions.run(id, await regressionDevice(device, packageName), packageName));
  handle('regression:replay-frame', (id, runId) => regressions.replayFrame(id, runId));
  handle('regression:stop', runId => regressions.stop(runId));
  handle('regression:report', async (id, run) => {
    const error = await shell.openPath(regressions.report(id, run));
    if (error) throw new Error(error);
  });
  handle('stability-loop:list', () => stabilityLoops.list());
  handle('stability-loop:start', async (input: StabilityLoopInput) => {
    validateStabilityLoop(input);
    const kea2 = input.mode === 'kea2' ? validateStabilityOptions({
      throttleMs: 300, maxEvents: 0, ...input.kea2, exploratory: true, minutes: input.maxMinutes!, monitorPerformance: false, takeScreenshots: false,
      script: undefined, exerciseCrud: undefined
    }, 'loop') : undefined;
    if (kea2?.figmaLink && !figmaConfiguration.token) throw new Error('请先在「Figma 连接配置」保存有读取权限的令牌，或留空 Figma 链接。');
    const device = await regressionDevice(input.deviceId, input.packageName);
    const script = input.mode === 'script' ? regressions.state().rows.find(row => row.id === input.scriptId && row.status === 'ready') : undefined;
    if (input.mode === 'script' && !script) throw new Error('请选择已同步的录制脚本。');
    if (input.mode === 'kea2' && !stabilityRunner.state().engine.ready) throw new Error('Kea2 运行环境尚未就绪。');
    return stabilityLoops.start(input, device, script?.name || 'Kea2 探索', store.settings, script ? () => regressions.yaml(script.id) : undefined,
      [minioConfiguration.current().secretKey, store.settings.model.apiKey], kea2);
  });
  handle('stability-loop:stop', id => stabilityLoops.stop(id));
  handle('stability-loop:performance', id => stabilityLoops.performanceFor(id));
  handle('stability-loop:evidence', (id, round) => stabilityLoops.evidence(id, round));
  handle('stability-loop:report', async id => {
    const record = stabilityLoops.get(id);
    if (record.status === 'running') throw new Error('测试停止或结束后即可导出报告。');
    const selected = await dialog.showSaveDialog(win, { title: '导出稳定性测试报告', defaultPath: `稳定性测试-${record.id.slice(0, 8)}.html`, filters: [{ name: 'HTML 报告', extensions: ['html'] }] });
    if (selected.canceled || !selected.filePath) return;
    const html = renderStabilityLoopReport(record, stabilityLoops.performanceFor(id), index => stabilityLoops.evidence(id, index));
    await fs.promises.writeFile(selected.filePath, html, 'utf8');
  });
  handle('stability-loop:native-report', async id => {
    const record = stabilityLoops.get(id);
    if (record.status === 'running') throw new Error('测试停止或结束后即可导出报告。');
    const name = loopNativeReportLabel(record);
    let source: string;
    if (record.mode === 'kea2') {
      if (!record.kea2SessionId) throw new Error('Kea2 报告尚未生成。');
      source = stabilityRunner.reportFile(record.kea2SessionId, true);
    } else {
      if (!record.midsceneReport) throw new Error('Midscene 报告尚未生成。');
      source = path.join(stabilityLoops.folder(id), record.midsceneReport);
      if (!fs.existsSync(source)) throw new Error('Midscene 报告尚未生成。');
    }
    const selected = await dialog.showSaveDialog(win, { title: `导出${name}`, defaultPath: `稳定性测试-${record.mode === 'kea2' ? 'Kea2' : 'Midscene'}-${record.id.slice(0, 8)}.html`, filters: [{ name: 'HTML 报告', extensions: ['html'] }] });
    if (selected.canceled || !selected.filePath) return;
    await fs.promises.copyFile(source, selected.filePath);
  });
  handle('state', snapshot);
  handle('figma:connection', includeToken => figmaConfiguration.state(includeToken === true));
  handle('figma:save', async (token: string, verificationLink?: string) => {
    return figmaConfiguration.save(token, verificationLink);
  });
  handle('figma:test', async (token: string, link: string) => {
    await figmaPng(figmaFrame(link), token || figmaConfiguration.token);
    figmaConfiguration.saveVerificationLink(link);
  });
  handle('open:figma', async (url: string) => {
    let target: URL;
    try { target = new URL(url); } catch { throw new Error('设计链接无效。'); }
    if (target.protocol !== 'https:' || !['figma.com', 'www.figma.com'].includes(target.hostname)) throw new Error('只支持打开 Figma 官网链接。');
    await shell.openExternal(target.toString());
  });
  handle('visual:list', () => visualComparisons.list());
  handle('visual:start', async (link: string, caseId: number, deviceId: string, packageName: string) => {
    validatePackageName(packageName);
    const device = await connectedDevice(deviceId);
    if (!(await installedApplications(adbPath, device.id)).some(app => app.packageName === packageName)) throw new Error('所选应用未安装在当前设备中。');
    checkPackageOperation(device);
    checkNoActiveExploration();
    if (runner.active) throw new Error('已有测试用例正在执行。');
    checkWorkspaceModel();
    const testCase = runnableCase(caseId);
    const trimmed = (link || '').trim();
    const provider = buildDesignProvider(trimmed);
    return visualComparisons.start(provider, testCase, device, packageName, () => {
      checkWorkspaceModel();
      checkPackageOperation(device);
      const run = runner.start([testCase], [device.id], 'single', packageName);
      return { run, done: runner.completion!, stop: () => runner.active?.id === run.id ? runner.stop() : Promise.resolve() };
    });
  });
  handle('visual:stop', id => visualComparisons.stop(id));
  handle('visual:image', (id, image) => visualComparisons.image(id, image));
  handle('visual:report', async id => {
    const file = await visualComparisons.reportFile(id);
    const selected = await dialog.showSaveDialog(win, { title: '下载 页面对比报告', defaultPath: `页面对比报告-${id.slice(0, 8)}.html`, filters: [{ name: 'HTML 报告', extensions: ['html'] }] });
    if (selected.canceled || !selected.filePath) return;
    await fs.promises.copyFile(file, selected.filePath);
  });
  handle('project:save', async project => {
    const validated = validateProject(project);
    store.project = database.config.enabled ? await database.saveProject(validated) : validated;
    const before = [...store.runs];
    const kept = retainedRuns(before, store.project.cases.map(c => c.id));
    store.runs = before.filter(r => kept.some(k => k.id === r.id) || store.pendingRunIds.includes(r.id));
    store.save(); cleanOldReports(store.dataPath, before, store.runs); return store.project;
  });
  handle('requirement:import', async () => {
    const selected = await dialog.showOpenDialog(win, { title: '选择需求文档', properties: ['openFile'], filters: [{ name: '需求文档', extensions: ['md', 'txt', 'docx', 'pdf'] }] });
    return selected.canceled ? null : readRequirement(selected.filePaths[0]);
  });
  handle('generate', async requirement => {
    if (generation) throw new Error('正在生成用例，请等待完成或取消。');
    if (typeof requirement !== 'string' || requirement.length > 500000) throw new Error('需求内容格式错误或过长。');
    const textModel = store.settings.textModel;
    if (!textModel?.model) throw new Error('请先在模型配置中设置文本模型。');
    generation = new AbortController();
    try { return await generateCases(textModel, store.prompt(), requirement, generation.signal); }
    finally { generation = undefined; }
  });
  handle('generate:cancel', () => generation?.abort());
  handle('cases:import', async () => {
    const selected = await dialog.showOpenDialog(win, { title: '导入用例 JSON', properties: ['openFile'], filters: [{ name: '用例 JSON', extensions: ['json'] }] });
    if (selected.canceled) return null;
    if (fs.statSync(selected.filePaths[0]).size > 10 * 1024 * 1024) throw new Error('用例文件不能超过 10 MB。');
    const parsed = JSON.parse(fs.readFileSync(selected.filePaths[0], 'utf8').replace(/^\uFEFF/, ''));
    return validateCases(Array.isArray(parsed) ? parsed : parsed.cases);
  });
  handle('cases:export', async (input: TestCase[], format: 'json' | 'md') => {
    const cases = validateCases(input);
    if (!['json', 'md'].includes(format)) throw new Error('导出格式无效。');
    const selected = await dialog.showSaveDialog(win, { title: '导出测试用例', defaultPath: `测试用例.${format}`, filters: [{ name: format === 'json' ? 'JSON' : 'Markdown', extensions: [format] }] });
    if (selected.canceled || !selected.filePath) return null;
    const content = format === 'json' ? JSON.stringify({ cases }, null, 2) : '# 测试用例\n\n' + cases.map(c => `## 用例 ${c.id}：${c.name}\n\n### 操作步骤\n\n${c.steps}\n\n### 预期结果\n\n${c.expected}\n`).join('\n');
    fs.writeFileSync(selected.filePath, content, 'utf8'); return selected.filePath;
  });
  handle('settings:save', (settings: Settings) => store.saveSettings(settings));
  handle('models:list', (config: WorkspaceModel, kind?: ModelKind) => listModels(validateModelConfig(config), kind));
  handle('models:test', (config: WorkspaceModel, kind?: ModelKind) => testModelConnection(validateModelConfig(config), kind));
  handle('models:lm-studio-deploy', async (kind: ModelKind) => {
    if (kind !== 'vision' && kind !== 'text') throw new Error('模型类型无效。');
    const notify = (message: string, state: LmStudioDeployProgress['state'] = 'running') =>
      win.webContents.send('models:lm-studio-deploy', { kind, message, state } satisfies LmStudioDeployProgress);
    try {
      const result = await deployLmStudioModel(kind, message => notify(message));
      notify(`${result.model} 已部署并加载，模型信息已自动填写。`, 'done');
      return result;
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error');
      throw error;
    }
  });
  handle('models:lm-studio-stop', async (kind: ModelKind) => {
    if (kind !== 'vision' && kind !== 'text') throw new Error('模型类型无效。');
    const notify = (message: string, state: LmStudioDeployProgress['state'] = 'running') =>
      win.webContents.send('models:lm-studio-deploy', { kind, message, state } satisfies LmStudioDeployProgress);
    try {
      const result = await stopLmStudioModel(kind, message => notify(message));
      notify(result.message, result.stopped ? 'done' : 'running');
      return result;
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error');
      throw error;
    }
  });
  handle('prompt:save', prompt => {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 100000) throw new Error('提示词不能为空，且不能超过 10 万字符。');
    atomicWrite(store.promptPath, prompt); return store.promptPath;
  });
  handle('prompt:open', async () => { const error = await shell.openPath(store.promptPath); if (error) throw new Error(error); });
  handle('devices', () => discoverWorkspaceDevices());
  handle('devices:mumu-instances', () => listMumuInstances());
  handle('devices:mumu-power', (index, poweredOn) => setMumuPower(index, poweredOn));
  handle('devices:connect', async address => {
    const target = validateAddress(address);
    const devices = await discoverWorkspaceDevices(target);
    const device = findDevice(devices, target);
    if (device?.state === 'unauthorized') throw new Error('请在 MuMu 实例内解锁 Android 并确认“允许 USB 调试”。');
    if (device?.state !== 'device') throw new Error(`无法连接 ${target}。Androider 会继续检测已启动的 MuMu 实例。`);
    return devices;
  });
  handle('devices:screenshot', async id => { assertDevice(id); return 'data:image/png;base64,' + (await screenshot(adbPath, id)).toString('base64'); });
  handle('devices:logs', (id, buffer) => { assertDevice(id); return readDeviceLogs(adbPath, id, buffer); });
  handle('devices:applications', id => { assertDevice(id); return installedApplications(adbPath, id); });
  handle('installation:applications', async id => installedApplications(adbPath, (await connectedDevice(id)).id, true));
  handle('installation:choose', async () => {
    if (installationInProgress) throw new Error('请等待当前安装任务结束。');
    const selected = await dialog.showOpenDialog(win, { title: '选择要安装或升级的 APK', properties: ['openFile'], filters: [{ name: 'Android APK', extensions: ['apk'] }] });
    if (selected.canceled || !selected.filePaths.length) return null;
    const file = selected.filePaths[0];
    const stat = await fs.promises.stat(file).catch(() => null);
    if (path.extname(file).toLowerCase() !== '.apk' || !stat?.isFile() || !stat.size) throw new Error('请选择有效且可读取的 APK 文件。');
    const metadata = await readApkManifest(file);
    const info = { id: randomUUID(), name: path.basename(file), size: stat.size, ...metadata };
    if (installationInProgress) throw new Error('请等待当前安装任务结束。');
    installationApk = { info, file, modified: stat.mtimeMs };
    installationPreview = undefined;
    return info;
  });
  handle('installation:preview', async (ids: string[], apkId: string): Promise<InstallationPreview> => {
    const apk = installationApk?.info;
    if (!apk || apk.id !== apkId) throw new Error('请重新选择 APK。');
    if (!Array.isArray(ids) || !ids.length) throw new Error('请选择安装实例。');
    ids.forEach(assertDevice);
    const id = randomUUID();
    installationPreviewRequest = id;
    installationPreview = undefined;
    const devices = await withMumuModels(await listDevices(adbPath));
    const targets = new Map(ids.map(id => {
      const device = findDevice(devices, id);
      return [device?.id || id, { device, label: device?.label || id }];
    }));
    const rows = await Promise.all([...targets].map(async ([deviceId, { device, label }]) => {
      const current: InstalledVersion = device?.state === 'device'
        ? await readInstalledVersion(adbPath, deviceId, apk.packageName)
        : { state: 'unknown', detail: '实例未连接，请刷新实例列表。' };
      return { deviceId, label, current, action: installationAction(current, apk) };
    }));
    const preview = { id, apkId, targets: rows };
    if (installationPreviewRequest === id && installationApk?.info.id === apkId) installationPreview = preview;
    return preview;
  });
  handle('installation:install', async (previewId: string) => {
    const selected = installationApk;
    const preview = installationPreview;
    if (!selected || !preview || preview.id !== previewId || preview.apkId !== selected.info.id) throw new Error('安装预检已过期，请刷新预检。');
    if (installationInProgress) throw new Error('请等待当前安装任务结束。');
    installationInProgress = true;
    installationPreview = undefined;
    let directory: string | undefined;
    let stagedFile: string | undefined;
    try {
      const { info: apk, file, modified } = selected;
      const verifySource = async () => {
        const stats = await fs.promises.stat(file).catch(() => null);
        if (!stats?.isFile() || stats.mtimeMs !== modified || stats.size !== apk.size) throw new Error('APK 文件已更改或移走，请重新选择。');
      };
      await verifySource();
      directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'androider-install-'));
      const snapshot = stagedFile = path.join(directory, 'install.apk');
      await fs.promises.copyFile(file, snapshot);
      await verifySource();
      const metadata = await readApkManifest(snapshot);
      if (metadata.packageName !== apk.packageName || metadata.versionCode !== apk.versionCode || metadata.versionName !== apk.versionName) {
        throw new Error('APK 包名或版本已变化，请重新选择。');
      }

      const startedAt = new Date().toISOString();
      const results = await Promise.all(preview.targets.map(async (target): Promise<InstallationResult> => {
        if (target.current.state === 'unknown') return { ...target, status: 'skipped', detail: target.current.detail };
        if (target.action === 'downgrade') return { ...target, status: 'skipped', detail: '目标 APK 的版本号低于已安装版本。' };
        try {
          return await withPackageOperation(target.deviceId, device =>
            installAndVerify(adbPath, { ...target, deviceId: device.id }, apk, snapshot));
        } catch (error) {
          return { ...target, status: 'skipped', detail: (error instanceof Error ? error.message : String(error)).slice(0, 600) };
        }
      }));
      lastInstallationReport = { id: randomUUID(), apk, startedAt, finishedAt: new Date().toISOString(), results };
      return lastInstallationReport;
    } finally {
      if (stagedFile) await fs.promises.unlink(stagedFile).catch(() => undefined);
      if (directory) await fs.promises.rmdir(directory).catch(() => undefined);
      installationInProgress = false;
    }
  });
  handle('installation:export', async (id: string) => {
    const report = lastInstallationReport;
    if (!report || report.id !== id) throw new Error('找不到可下载的安装升级报告。');
    const selected = await dialog.showSaveDialog(win, {
      title: '下载安装升级报告', defaultPath: `安装升级报告-${report.apk.packageName}-${report.id.slice(0, 8)}.html`,
      filters: [{ name: 'HTML 报告', extensions: ['html'] }]
    });
    if (selected.canceled || !selected.filePath) return false;
    atomicWrite(selected.filePath, renderInstallationReport(report));
    return true;
  });
  async function uninstallApplications(ids: string[], name: string) {
    if (!Array.isArray(ids) || !ids.length) throw new Error('请选择要卸载应用的实例。');
    ids.forEach(assertDevice);
    const packageName = validatePackageName(name);
    if (uninstallInProgress) throw new Error('已有卸载任务正在进行。');
    uninstallInProgress = true;
    try {
      const devices = await withMumuModels(await listDevices(adbPath));
      const targets = new Map<string, string>();
      for (const id of ids) {
        const device = findDevice(devices, id);
        targets.set(device?.id || id, device?.label || id);
      }
      const instances = [...targets].map(([id, label]) => label === id ? id : `${label}（${id}）`);
      const answer = await dialog.showMessageBox(win, {
        type: 'warning', title: '卸载应用', message: `从 ${targets.size} 台实例卸载 ${packageName}？`,
        detail: `应用及其本地数据将从以下实例删除。\n${instances.join('\n')}`,
        buttons: ['取消', '卸载'], defaultId: 0, cancelId: 0, noLink: true
      });
      if (answer.response !== 1) return null;
      const startedAt = new Date().toISOString();
      const results = await Promise.all([...targets].map(async ([deviceId, label]): Promise<UninstallDeviceResult> => {
        try {
          const result = await withPackageOperation(deviceId, async device => {
            if (!(await installedApplications(adbPath, device.id, true)).some(app => app.packageName === packageName)) {
              throw new Error('此实例中找不到可卸载的目标应用。');
            }
            return uninstallAndVerify(adbPath, device, packageName);
          });
          return { ...result, label };
        } catch (cause) {
          return { deviceId, label, command: 'skipped', detail: cause instanceof Error ? cause.message : String(cause), users: [], paths: [], notes: [] };
        }
      }));
      lastUninstallReport = { id: randomUUID(), packageName, startedAt, finishedAt: new Date().toISOString(), devices: results };
      return lastUninstallReport;
    } finally {
      uninstallInProgress = false;
    }
  }
  handle('installation:uninstall-many', uninstallApplications);
  handle('installation:uninstall', async (id, name) => {
    const report = await uninstallApplications([id], name);
    if (!report) return false;
    const result = report.devices[0];
    if (result.command !== 'success') throw new Error(result.detail || '卸载失败。');
    return true;
  });
  handle('uninstall:export', async (id: string) => {
    const report = lastUninstallReport;
    if (!report || report.id !== id) throw new Error('找不到可下载的卸载报告。');
    const selected = await dialog.showSaveDialog(win, {
      title: '下载卸载报告', defaultPath: `卸载报告-${report.packageName}-${report.id.slice(0, 8)}.html`,
      filters: [{ name: 'HTML 报告', extensions: ['html'] }]
    });
    if (selected.canceled || !selected.filePath) return false;
    atomicWrite(selected.filePath, renderUninstallReport(report));
    return true;
  });
  handle('security:state', () => ({
    ...securityScanner.state(),
    config: structuredClone(securityConfiguration.value),
    credentialWarning: securityConfiguration.warning
  }));
  handle('security:config', async config => {
    checkDeployment('mobsf');
    return securityConfiguration.save(config);
  });
  handle('security:test', config => securityScanner.test(config));
  handle('security:deploy', deployMobsf);
  handle('security:setup-help', async () => {
    const file = app.isPackaged ? path.join(process.resourcesPath, 'security-service', 'index.html') : path.join(__dirname, '..', 'docs', 'mobsf-setup.html');
    const error = await shell.openPath(file); if (error) throw new Error(error);
  });
  handle('security:choose-apk', async () => {
    const selected = await dialog.showOpenDialog(win, { title: '选择需要安全扫描的 APK', properties: ['openFile'], filters: [{ name: 'Android APK', extensions: ['apk'] }] });
    return selected.canceled ? null : securityScanner.select(selected.filePaths[0]);
  });
  handle('security:start', apkId => { checkDeployment('mobsf'); return securityScanner.start(apkId, securityConfiguration.value); });
  handle('security:start-combined', async (input: SecurityRuntimeInput) => {
    const device = await connectedDevice(input?.deviceId);
    const packageName = validatePackageName(input.packageName);
    if (!(await installedApplications(adbPath, device.id)).some(item => item.packageName === packageName)) throw new Error('所选应用未安装在当前设备中。');
    if (runner.active || stabilityRunner.active || stabilityLoops.usesKea2 || visualComparisons.activeId) throw new Error('已有测试正在执行，请等待结束后再开始安全扫描。');
    checkDeployment('mobsf');
    checkPackageOperation(device);
    return securityScanner.startCombined(securityConfiguration.value, device, packageName, {
      async captureApk(file, signal) {
        const reply = await adbCommand(adbPath, ['-s', device.id, 'shell', 'pm', 'path', packageName], 12000, signal);
        const paths = reply.split(/\r?\n/).filter(line => line.startsWith('package:')).map(line => line.slice(8).trim());
        const base = paths.length === 1 ? paths[0] : paths.find(remote => remote.endsWith('/base.apk'));
        if (!base || !/^\/[\w./~+=-]+\.apk$/i.test(base) || path.posix.normalize(base) !== base) throw new Error('无法读取所选应用的基础 APK 路径。');
        await adbCommand(adbPath, ['-s', device.id, 'pull', base, file], 120000, signal);
        return paths.length > 1;
      }
    });
  });
  handle('security:read', id => securityScanner.read(id));
  handle('security:cancel', id => securityScanner.cancel(id));
  handle('security:report', async (id, format) => { const error = await shell.openPath(securityScanner.report(id, format)); if (error) throw new Error(error); });
  handle('performance:state', () => performanceMonitor.state());
  handle('performance:read', id => performanceMonitor.read(id));
  handle('performance:start', async (id: string, packageName: string) => {
    assertDevice(id); validatePackageName(packageName);
    const device = findDevice(await listDevices(adbPath), id);
    if (device?.state !== 'device') throw new Error('实例未连接，请检测模拟器后重试。');
    if (!(await installedApplications(adbPath, device.id)).some(app => app.packageName === packageName)) throw new Error('所选应用未安装在当前实例中，请刷新应用列表。');
    return performanceMonitor.start(device, packageName);
  });
  handle('performance:stop', id => performanceMonitor.stop(id));
  handle('stability:state', () => stabilityRunner.state());
  handle('stability:read', id => stabilityRunner.read(id));
  handle('stability:start', async (id: string, packageName: string, options) => {
    assertDevice(id); validatePackageName(packageName);
    const device = findDevice(await listDevices(adbPath), id);
    if (device?.state !== 'device') throw new Error('设备未连接，请刷新设备列表后重试。');
    if (!(await installedApplications(adbPath, device.id)).some(item => item.packageName === packageName)) throw new Error('所选应用未安装在当前设备中。');
    if (runner.active || visualComparisons.activeId || stabilityLoops.usesKea2) throw new Error('已有测试正在执行，请先停止或等待结束，再开始专项测试。');
    if (securityScanner.activeDevice) throw new Error('安全扫描正在运行，请等待结束后再开始专项测试。');
    checkPackageOperation(device);
    return stabilityRunner.start(device, packageName, { ...options, exploratory: true, exerciseCrud: options?.exerciseCrud ?? true }, figmaConfiguration.token);
  });
  handle('stability:stop', id => stabilityRunner.stop(id));
  handle('stability:saved-script', savedStabilityRule);
  handle('stability:remove-script', (packageName: string) => { stabilityRules.save(packageName, null); });
  handle('stability:scripts', () => stabilityRules.list());
  handle('stability:apply-script', (packageName: string, scriptId: string) => stabilityRules.apply(packageName, scriptId));
  handle('stability:script', async (packageName: string) => {
    validatePackageName(packageName);
    const selected = await dialog.showOpenDialog(win, { title: '选择 Kea2 单文件规则脚本', properties: ['openFile'], filters: [{ name: 'Python 规则脚本', extensions: ['py'] }] });
    if (selected.canceled) return null;
    const file = selected.filePaths[0];
    if (fs.statSync(file).size > 1024 * 1024) throw new Error('规则脚本不能超过 1 MB。');
    return stabilityRules.save(packageName, { name: path.basename(file), content: fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '') });
  });
  handle('stability:report', async (id, native) => { const error = await shell.openPath(stabilityRunner.reportFile(id, native === true)); if (error) throw new Error(error); });
  handle('stability:folder', async id => { const error = await shell.openPath(stabilityRunner.folder(id)); if (error) throw new Error(error); });
  async function startCaseRun(ids: number[], deviceIds: string[], kind: 'single' | 'batch', packageName?: string, profile?: WeakNetworkProfile) {
    if (closing) throw new Error('Androider 正在关闭。');
    checkNoActiveExploration();
    if (!Array.isArray(ids) || !ids.length || ids.length > 2000 || new Set(ids).size !== ids.length) throw new Error('请至少选择一条用例。');
    if (!Array.isArray(deviceIds) || !deviceIds.length || deviceIds.length > 32 || new Set(deviceIds).size !== deviceIds.length) throw new Error('请在模拟器配置中选择 1–32 个实例。');
    deviceIds.forEach(assertDevice);
    const runPackage = typeof packageName === 'string' && packageName.trim() ? validatePackageName(packageName) : '';
    checkWorkspaceModel();
    const connected = await listDevices(adbPath);
    for (const id of deviceIds) if (findDevice(connected, id)?.state !== 'device') throw new Error(`实例 ${id} 未就绪，请刷新模拟器连接。`);
    const cases = ids.map(runnableCase);
    if (!['single', 'batch'].includes(kind)) throw new Error('运行类型无效。');
    checkNoActiveExploration();
    if (visualComparisons.activeId) throw new Error('页面对比正在执行，请先停止或等待结束。');
    const targets = selectedDeviceIds(connected, deviceIds);
    for (const id of targets) checkPackageOperation(findDevice(connected, id)!);
    if (runPackage) {
      for (const id of targets) {
        if (!(await installedApplications(adbPath, id)).some(app => app.packageName === runPackage)) {
          throw new Error(`应用 ${runPackage} 未安装在实例 ${id} 中，请先在「安装升级」中安装，或重新选择应用。`);
        }
      }
    }
    let network: WeakNetworkRun | undefined;
    if (profile) {
      const [mumu, labeled] = await Promise.all([readMumuInstances(), withMumuModels(connected)]);
      const instances = mumu.instances.filter(instance => instance.state === 'running');
      const devices = targets.map(id => {
        const instance = instances.find(instance => instance.addresses.some(address => findDevice(connected, address)?.id === id));
        if (!instance) throw new Error(`实例 ${id} 未匹配到正在运行的本机 MuMu。请刷新实例列表后重试。`);
        return { id, label: labeled.find(device => device.id === id)?.label || instance.name, setup: 'pending' as const, restoration: 'not-needed' as const };
      });
      network = { packageName: runPackage, profile, devices };
    }
    if (closing) throw new Error('Androider 正在关闭。');
    checkNoActiveExploration();
    if (visualComparisons.activeId) throw new Error('页面对比正在执行，请先停止或等待结束。');
    for (const id of targets) checkPackageOperation(findDevice(connected, id)!);
    return runner.start(cases, targets, kind, runPackage || undefined, network);
  }
  handle('run:start', (ids, deviceIds, kind, packageName) => startCaseRun(ids, deviceIds, kind, packageName));
  handle('weak-network:start', (ids: number[], deviceIds: string[], packageName: string, profile: keyof typeof weakNetworkProfiles) => {
    if (typeof profile !== 'string' || !Object.hasOwn(weakNetworkProfiles, profile)) throw new Error('请选择有效的弱网环境。');
    if (typeof packageName !== 'string' || !packageName.trim()) throw new Error('请填写被测应用包名。');
    return startCaseRun(ids, deviceIds, 'batch', packageName.trim(), weakNetworkProfiles[profile]);
  });
  handle('weak-network:export', async (id: string) => {
    const run = store.runs.find(item => item.id === id && item.weakNetwork);
    if (!run || run.status === 'running') throw new Error('弱网报告尚未生成。');
    const selected = await dialog.showSaveDialog(win, {
      title: '下载弱网测试报告', defaultPath: `弱网测试报告-${run.id.slice(0, 8)}.html`,
      filters: [{ name: 'HTML 报告', extensions: ['html'] }]
    });
    if (selected.canceled || !selected.filePath) return false;
    atomicWrite(selected.filePath, renderWeakNetworkReport(run));
    return true;
  });
  handle('run:stop', () => runner.stop());
  handle('report:open', async (runId: string, caseId?: number, deviceId?: string) => {
    const run = store.runs.find(r => r.id === runId); if (!run) throw new Error('运行记录不存在。');
    await ensureReports(run);
    const result = run.results.find(r => r.id === caseId && r.deviceId === deviceId);
    const file = result?.report ? safeResultFile(result.report) : path.join(store.dataPath, 'reports', run.id, caseId ? `case-${Number(caseId)}.html` : 'index.html');
    if (!fs.existsSync(file)) throw new Error('报告尚未生成。');
    const error = await shell.openPath(file); if (error) throw new Error(error);
  });
  handle('result:screenshot', async (runId: string, caseId: number, deviceId: string) => {
    const run = store.runs.find(r => r.id === runId);
    if (!run) throw new Error('运行记录不存在。');
    await ensureReports(run);
    const result = run.results.find(r => r.id === caseId && r.deviceId === deviceId);
    if (!result?.screenshot) throw new Error('此结果没有截图。');
    return 'data:image/png;base64,' + fs.readFileSync(safeResultFile(result.screenshot)).toString('base64');
  });
  handle('data:open', () => shell.openPath(store.dataPath));
  handle('database:save', async config => {
    checkDeployment('postgres');
    if (runner.active) throw new Error('请等待测试完成后再切换数据库。');
    if (database.config.enabled && !sameDatabaseTarget(config, database.config)) throw new Error('请先断开当前数据库，再保存其他数据库的连接信息。');
    return database.save({ ...config, enabled: database.config.enabled });
  });
  handle('database:test', config => database.test(config));
  handle('database:deploy', () => withDeployment('postgres', async () => {
    const current = database.config;
    const sameTarget = sameDatabaseTarget(current, defaultDatabaseConfig);
    if (current.enabled && !sameTarget) throw new Error('请先断开当前数据库，再部署本机 PostgreSQL。');
    if (current.enabled && runner.active) throw new Error('请等待测试完成后再部署本机 PostgreSQL。');
    const local = { ...defaultDatabaseConfig, enabled: current.enabled };
    local.password = await deployLocalService('postgres', {
      ...deploymentPaths(),
      sqlPath: database.sqlPath,
      savedSecret: sameTarget ? current.password : undefined,
      probe: password => database.test({ ...local, password })
    });
    const changed = !sameTarget || local.ssl !== current.ssl || local.password !== current.password;
    if (current.enabled && runner.active && (changed || !database.connected)) throw new Error('请等待测试完成后再保存本机 PostgreSQL 连接信息。');
    if (changed) await database.save(local);
    if (local.enabled && !database.connected) await database.connect();
    void serviceConnections.refreshQuietly();
    return database.state();
  }));
  handle('database:connect', async () => {
    checkDeployment('postgres');
    if (runner.active) throw new Error('请等待测试完成后再切换数据库。');
    await database.connect();
    await refreshDatabase(true);
    void serviceConnections.refreshQuietly();
    return snapshot();
  });
  handle('database:disconnect', async () => {
    checkDeployment('postgres');
    if (runner.active) throw new Error('请等待测试完成后再切换数据库。');
    if (store.pendingRunIds.length) throw new Error('尚有执行结果待补写，请先重新连接当前数据库完成同步。');
    const before = [...store.runs];
    await database.save({ ...database.config, enabled: false });
    const backup = path.join(store.dataPath, 'local-workspace.json');
    if (fs.existsSync(backup)) {
      const local = JSON.parse(fs.readFileSync(backup, 'utf8'));
      store.project = validateProject(local.project);
      store.runs = [...before.filter(run => run.weakNetwork), ...(local.runs || []).filter((run: import('../shared/types').Run) => !run.weakNetwork)]
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      fs.unlinkSync(backup);
    }
    store.save(); cleanOldReports(store.dataPath, before, store.runs); return snapshot();
  });
  handle('database:refresh', async () => { if (runner.active) throw new Error('正在执行测试，请稍后再同步。'); await database.connect(); await refreshDatabase(); return snapshot(); });
  handle('database:init-sql', () => fs.readFileSync(database.sqlPath, 'utf8'));
  handle('database:initialize', async () => {
    checkDeployment('postgres');
    if (runner.active) throw new Error('请等待测试完成后再执行 SQL。');
    await database.initialize();
    if (database.config.enabled) await refreshDatabase();
    return snapshot();
  });
  handle('database:sql', async sql => { if (runner.active) throw new Error('测试执行期间不能执行 SQL。'); return database.executeSql(sql); });
}

function snapshot() { return { project: store.project, settings: store.settings, runs: store.runs, prompt: store.prompt(), promptPath: store.promptPath, dataPath: store.dataPath, database: database.state(), credentialWarnings: store.credentialWarnings, modelMigration: store.modelMigration, serviceConnections: serviceConnections?.status }; }
async function refreshDatabase(activate = false) {
  if (!database.initialized) {
    if (activate && !database.config.enabled) {
      store.atomic('local-workspace.json', JSON.stringify({ project: store.project, runs: store.runs }));
      database.enable();
    }
    store.save(); return;
  }
  for (const id of [...store.pendingRunIds]) {
    const run = store.runs.find(r => r.id === id);
    if (run) await database.persistRun(run);
    store.pendingRunIds = store.pendingRunIds.filter(item => item !== id); store.save();
  }
  const before = [...store.runs];
  const project = await database.loadProject();
  const runs = await database.loadRuns();
  if (activate && !database.config.enabled) {
    store.atomic('local-workspace.json', JSON.stringify({ project: store.project, runs: store.runs }));
    database.enable();
  }
  store.project = project;
  store.runs = [...before.filter(run => run.weakNetwork), ...runs].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  store.save();
  cleanOldReports(store.dataPath, before, store.runs);
}
async function ensureReports(run: import('../shared/types').Run) {
  if (run.weakNetwork) {
    if (!fs.existsSync(path.join(store.dataPath, 'reports', run.id, 'index.html'))) writeReports(store.dataPath, run);
    return;
  }
  if (database.config.enabled && (run.results.some(r => r.report === 'database' || r.screenshot === 'database') || !fs.existsSync(path.join(store.dataPath, 'reports', run.id, 'index.html')))) {
    await database.materialize(run); store.save();
  }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    store = new Store(dataPath, app.isPackaged ? path.join(process.resourcesPath, 'prompts', 'test-cases.md') : path.join(__dirname, '..', 'prompts', 'test-cases.md'));
    database = new Database(store.dataPath, app.isPackaged ? path.join(process.resourcesPath, 'database', 'init.sql') : path.join(__dirname, '..', 'database', 'init.sql'));
    if (database.config.enabled) try { await database.connect(); await refreshDatabase(); } catch { /* Show connection failure in the database configuration page. */ }
    win = new BrowserWindow({ width: 1440, height: 940, minWidth: 1120, minHeight: 720, title: 'Androider · AI 测试工作台', backgroundColor: '#f5f6fa', webPreferences: { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true } });
    performanceMonitor = new PerformanceMonitor(store.dataPath, adbPath, update => { if (!win.isDestroyed()) win.webContents.send('performance:update', update); });
    const keaRuntime = app.isPackaged ? path.join(process.resourcesPath, 'kea2-runtime') : path.join(__dirname, '..', 'tools', 'kea2-runtime');
    stabilityRunner = new StabilityRunner(store.dataPath, adbPath, keaRuntime, app.isPackaged ? path.join(keaRuntime, 'bridge.py') : path.join(__dirname, '..', 'scripts', 'kea2-bridge.py'), update => { if (!win.isDestroyed()) win.webContents.send('stability:update', update); });
    stabilityRules = new StabilityRules(store.dataPath);
    securityConfiguration = new SecurityConfiguration(store.dataPath);
    figmaConfiguration = new FigmaConfiguration(store.dataPath);
    visualComparisons = new VisualComparisons(store.dataPath, safeResultFile, {
      adbPath, model: () => store.settings.model, modelName: () => store.settings.model.model
    });
    securityScanner = new SecurityScanner(store.dataPath, record => { if (!win.isDestroyed()) win.webContents.send('security:update', record); });
    serviceConnections = new ServiceConnections({
      security: securityConfiguration, figma: figmaConfiguration, scanner: securityScanner
    });
    runner = new Runner(store, adbPath, path.join(__dirname, 'worker.cjs'), run => { if (!win.isDestroyed()) win.webContents.send('run:update', run); }, async run => {
      if (!database.config.enabled || run.weakNetwork) return;
      store.pendingRunIds = Array.from(new Set([...store.pendingRunIds, run.id])); store.save();
      // Enabled but not connected yet: keep the result queued for the next reconnect
      // instead of surfacing a misleading red error that looks like a test failure.
      if (!database.connected) {
        run.persistenceNotice = '结果已保存到本地，重新连接数据库后会自动补写。';
        return;
      }
      // A genuine write failure while connected stays a real error (surfaced by Runner.finish).
      await database.persistRun(run);
      store.pendingRunIds = store.pendingRunIds.filter(id => id !== run.id); store.save();
    });
    minioConfiguration = new MinioConfiguration(store.dataPath);
    const codeScanRuntime = app.isPackaged ? path.join(process.resourcesPath, 'code-scan-runtime') : path.join(__dirname, '..', 'scripts', 'code-scan-runtime');
    codeScans = new CodeScans(store.dataPath, codeScanRuntime, () => store.settings.textModel);
    regressions = new Regressions(store.dataPath, {
      adbPath, workerPath: path.join(__dirname, 'worker.cjs'),
      storage: () => minioConfiguration.current(), settings: () => store.settings,
      notify: state => { if (!win.isDestroyed()) win.webContents.send('regression:update', state); }
    });
    stabilityLoops = new StabilityLoops(store.dataPath, adbPath, path.join(__dirname, 'worker.cjs'), async (record, signal, options, hooks) => {
      signal.throwIfAborted();
      const target = { id: record.deviceId, label: record.deviceLabel, state: 'device' };
      const session = stabilityRunner.start(target, record.packageName, {
        ...options,
        script: savedStabilityRule(record.packageName) || undefined
      }, figmaConfiguration.token, 'loop', hooks);
      const abort = () => { void stabilityRunner.stop(session.id).catch(() => undefined); };
      signal.addEventListener('abort', abort, { once: true });
      try {
        const result = await stabilityRunner.waitForCompletion(session.id);
        const exploration = { events: result.steps, crashes: result.crashCount, anrs: result.anrCount, ruleFailures: result.ruleFailures + result.ruleErrors,
          ruleName: result.options.script?.name, loginStatus: result.loginResult?.status, endReason: result.endReason, figmaCoverage: result.figmaCoverage };
        const failed = result.status === 'failed' || result.crashCount > 0 || result.anrCount > 0 || result.ruleFailures > 0 || result.ruleErrors > 0;
        return { status: failed ? 'failed' : result.status === 'completed' ? 'passed' : 'cancelled', steps: [], exploration,
          sessionId: session.id, nativeReportReady: fs.existsSync(path.join(stabilityRunner.folder(session.id), `res_${session.id}`, 'bug_report.html')),
          message: result.error || (failed ? 'Kea2 发现崩溃、ANR 或规则失败。' : 'Kea2 已结束，已保存探索结果。'), logs: stabilityRunner.read(session.id).logs };
      } finally { signal.removeEventListener('abort', abort); }
    });
    registerIpc();
    void codeScans.reconcile();
    void regressions.reconcile().catch(() => undefined);
    void serviceConnections.refreshQuietly();
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.on('close', event => {
      if (closing) return;
      closing = true;
      event.preventDefault();

      // Closing the window must always terminate Androider.exe. Stop active
      // work first, but never let a stuck cleanup keep the process alive.
      performanceMonitor.stopActive();
      generation?.abort();

      const securityId = securityScanner.state().activeId;
      const visualId = visualComparisons.activeId;
      const weakNetworkActive = Boolean(runner.active?.weakNetwork);
      const stop = visualId ? visualComparisons.stop(visualId) : runner.stop();
      const cleanup = Promise.all([
        stop,
        regressions.close(),
        stabilityLoops.stop(),
        apkDiff.close(),
        codeScans.close(),
        stabilityRunner.stopActive(),
        securityId ? securityScanner.cancel(securityId) : undefined,
        weakNetworkActive ? stop.catch(() => undefined).then(stopFallbackAdbServer) : stopFallbackAdbServer()
      ]).catch(() => undefined).finally(() => { try { securityScanner.close(); } catch { /* Force exit below regardless. */ } });

      void Promise.race([cleanup, new Promise(resolve => setTimeout(resolve, weakNetworkActive ? 22000 : 2500))]).finally(() => app.exit(0));
    });
    return win.loadFile(path.join(__dirname, 'index.html'));
  }).catch(error => { dialog.showErrorBox('Androider 启动失败', error.message); app.quit(); });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { void apkDiff.close(); performanceMonitor?.stopActive(); securityScanner?.close(); void regressions?.close(); void stabilityLoops?.stop(); void codeScans?.close(); });
  app.on('will-quit', () => { void stopFallbackAdbServer(); });
}
