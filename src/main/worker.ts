import fs from 'node:fs/promises';
import path from 'node:path';
import { adbCommand, launchAndroidApp, packageDisplay, physicalDisplayToken, screenshot } from './adb';
import { redact } from './domain';
import { createMiniCpmClient, executeMiniCpmSteps } from './minicpm';
import { captureUiSnapshot } from './android-ui';
import { playbackRegressionGestures } from './regression-recorder';
import { usesMiniCpmAdapter, usesGemmaVisionAdapter, midsceneModelFamily } from '../shared/model-config';
import type { CaseProgress, Settings, TestCase } from '../shared/types';
import type { RegressionStep } from '../shared/regression';

// 截图在送给视觉模型前缩小，降低 token 与推理耗时；Midscene 会自动把模型返回的坐标换算回逻辑坐标。
const SCREENSHOT_SHRINK_FACTOR = 2;

process.once('message', async (input: { testCase: TestCase; settings: Settings; deviceId: string; adbPath: string; reportDir: string; yaml?: string; yamlLaunch?: string; resetScroll?: boolean }) => {
  const { testCase, settings, deviceId, adbPath, reportDir, yaml, yamlLaunch, resetScroll } = input;
  const launchPackage = yaml !== undefined ? yamlLaunch : settings.packageName;
  let agent: Awaited<ReturnType<typeof import('@midscene/android').agentFromAdbDevice>> | undefined;
  let error: string | undefined;
  let report: string | undefined;
  let screenshotFile: string | undefined;
  // MuMu 多开时每个实例是独立 display，默认截图/点击只落在 display 0（桌面）。
  // 先启动应用并探测其窗口所在屏，再让 Midscene 把整个执行过程定向到该屏。
  let displayIndex: number | undefined;
  let displayToken: string | undefined;
  let probePackage: string | undefined;
  const log = (message: string) => process.send?.({ type: 'log', message });
  let currentProgress: CaseProgress = { phase: 'preparing', message: '正在初始化执行环境…' };
  const progress = (update: Partial<CaseProgress>) => {
    currentProgress = { ...currentProgress, ...update };
    process.send?.({ type: 'progress', progress: currentProgress });
  };
  const phase = (phase: CaseProgress['phase'], message: string) => progress({ phase, message, step: undefined, totalSteps: undefined });
  const captureUi = () => captureUiSnapshot(adbPath, deviceId);
  try {
    progress(currentProgress);
    const model = settings.model;
    const miniCpm = usesMiniCpmAdapter(model);
    const gemma = usesGemmaVisionAdapter(model);
    const family = midsceneModelFamily(model);
    process.env.MIDSCENE_RUN_DIR = reportDir;
    if (launchPackage) {
      phase('launching', `正在启动应用 ${launchPackage}`);
      log(`启动应用 ${launchPackage}`);
      await launchAndroidApp(adbPath, deviceId, launchPackage);
    }
    // 每一轮都要探测：脚本后续轮次不再 launch，但应用仍可能停在其他 MuMu display。
    probePackage = launchPackage || (yaml !== undefined ? settings.packageName : undefined);
    if (probePackage) {
      // 应用窗口注册有延迟；MuMu 多开时它常在 display 2/3 等非默认屏。
      for (let attempt = 0; attempt < 10; attempt++) {
        const found = await packageDisplay(adbPath, deviceId, probePackage, true);
        if (found !== undefined) { displayIndex = found > 0 ? found : undefined; break; }
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      if (displayIndex) {
        displayToken = await physicalDisplayToken(adbPath, deviceId, displayIndex);
        // yadb 无法定向非默认屏（中文输入会落到桌面）；MuMu 的 input -d text 支持中文。
        process.env.MIDSCENE_ANDROID_IME_STRATEGY = 'adb';
        log(`应用运行在 display ${displayIndex}，截图与点击将定位到该屏幕。`);
      } else log('应用位于默认屏或未探测到窗口，继续使用默认屏执行。');
    }
    const adbServerPort = process.env.ANDROID_ADB_SERVER_PORT;
    const { agentFromAdbDevice } = await import('@midscene/android');
    log('正在创建 Midscene Android Agent…');
    phase('preparing', '正在连接设备并创建 Android Agent…');
    agent = await agentFromAdbDevice(deviceId, {
      androidAdbPath: adbPath,
      ...(adbServerPort ? { remoteAdbPort: Number(adbServerPort), remoteAdbHost: process.env.ANDROID_ADB_SERVER_HOST || '127.0.0.1' } : {}),
      // Midscene 会用 input -d 发送点击/滑动，并用物理 display ID 截图。
      ...(displayIndex ? { displayId: displayIndex, usePhysicalDisplayIdForScreenshot: true } : {}),
      generateReport: true, outputFormat: 'single-html', autoPrintReportMsg: false,
      reportFileName: `case-${testCase.id}`, cache: false,
      screenshotShrinkFactor: SCREENSHOT_SHRINK_FACTOR,
      exposeRunAdbShellAction: yaml !== undefined || !miniCpm,
      ...(miniCpm ? { createOpenAIClient: async (client: any) => createMiniCpmClient(client, log, captureUi), replanningCycleLimit: 30 } : {}),
      ...(yaml !== undefined && !model.model ? { createOpenAIClient: async () => { throw new Error('此步骤需要视觉模型，请先在模型配置中选择模型。'); } } : {}),
      ...(model.model ? { modelConfig: {
        MIDSCENE_MODEL_BASE_URL: model.baseUrl,
        MIDSCENE_MODEL_API_KEY: model.apiKey || 'local-no-key',
        MIDSCENE_MODEL_NAME: model.model,
        ...(family ? { MIDSCENE_MODEL_FAMILY: family } : {}),
        // Gemma has no dedicated adapter; it borrows glm-v for bbox localization.
        // GLM-only request params must be disabled or the OpenAI-compatible server rejects them.
        ...(gemma ? {
          MIDSCENE_MODEL_REASONING_ENABLED: 'default',
          MIDSCENE_MODEL_RESPONSE_FORMAT: 'none'
        } : {}),
        MIDSCENE_MODEL_TIMEOUT: String(Math.min(settings.caseTimeout * 1000, 180000))
      } } : yaml !== undefined ? { modelConfig: {
        // Midscene requires these metadata fields even for a pure ADB workflow.
        // The factory above rejects visual actions before they can call a provider.
        MIDSCENE_MODEL_BASE_URL: 'http://127.0.0.1:1/v1',
        MIDSCENE_MODEL_NAME: 'adb-only',
        MIDSCENE_MODEL_API_KEY: 'no-model-configured',
        MIDSCENE_MODEL_FAMILY: 'qwen3-vl'
      } } : {}),
      onTaskStartTip: tip => { log(String(tip)); progress({ message: String(tip) }); },
      aiContexts: { aiAct: '严格按测试用例操作，不要为了让断言成功而修改测试数据或跳过步骤。操作步骤包含中间检查点时应检查；失败就报错。' }
    });
    if (yaml !== undefined) {
      const writeReport = agent._writeYamlExecutionReport.bind(agent);
      agent._writeYamlExecutionReport = async record => {
        const steps: RegressionStep[] = record.document.cases.flatMap(task => {
          const results = record.execution?.cases.find(outcome => outcome.caseIndex === task.caseIndex)?.run?.steps;
          return task.definition.steps.map((step, index) => {
            const result = results?.find(outcome => outcome.stepIndex === index);
            return {
              task: task.definition.name,
              name: regressionStepName(step.node, step.input),
              index: index + 1,
              status: result?.status === 'success' ? 'passed' : result?.status === 'failed' ? 'failed' : 'skipped',
              durationMs: result?.durationMs, startedAt: result?.startedAt, endedAt: result?.endedAt
            };
          });
        });
        process.send?.({ type: 'regression-steps', steps });
        return writeReport(record);
      };
      phase('executing', '正在回放 YAML 脚本…');
      let target = { width: 0, height: 0 };
      if (yaml.includes('androider-screen:')) {
        const frame = await screenshot(adbPath, deviceId, displayToken);
        target = { width: frame.readUInt32BE(16), height: frame.readUInt32BE(20) };
      }
      if (resetScroll) {
        // 录制时页面通常在顶部；循环回放前先滚回顶部，否则上一轮残留的滚动位置
        // 会让录制的绝对坐标落在空白处，看起来像"没有操作"。
        if (!target.width || !target.height) {
          const frame = await screenshot(adbPath, deviceId, displayToken);
          target = { width: frame.readUInt32BE(16), height: frame.readUInt32BE(20) };
        }
        const x = Math.round(target.width / 2), from = Math.round(target.height * 0.2), to = Math.round(target.height * 0.85);
        try {
          for (let attempt = 0; attempt < 2; attempt++) {
            await adbCommand(adbPath, ['-s', deviceId, 'shell', 'input', ...(displayIndex ? ['-d', String(displayIndex)] : []),
              'swipe', String(x), String(from), String(x), String(to), '300'], 8000);
          }
          log('回放前已将应用页面滚动到顶部。');
        } catch (cause: any) { log(`回放前回顶失败，按原页面继续：${cause.message}`); }
      }
      const playback = playbackRegressionGestures(yaml, target, displayIndex);
      await agent.runYaml(playback);
    } else {
      await agent.recordToReport('用例名称', { content: testCase.name || `用例 ${testCase.id}` });
      phase('executing', '正在执行操作步骤');
      log('执行操作步骤');
      if (miniCpm) await executeMiniCpmSteps(agent, settings, testCase.steps, log, captureUi, (step, totalSteps, message) => progress({ step, totalSteps, message }));
      else await agent.aiAct(testCase.steps);
      phase('asserting', '正在验证预期结果');
      log('验证预期结果');
      await agent.aiAssert(testCase.expected);
      log('预期结果验证通过');
    }
  } catch (cause: any) { error = redact(String(cause?.message || cause), [settings.model.apiKey]); }
  finally {
    phase('finishing', '正在保存截图和执行报告…');
    try {
      const buffer = await screenshot(adbPath, deviceId, displayToken);
      screenshotFile = path.join(reportDir, `case-${testCase.id}.png`);
      await fs.writeFile(screenshotFile, buffer);
    } catch (cause: any) { log(`未保存截图：${cause.message}`); }
    if (agent) {
      try { await agent.destroy(); } catch (cause: any) { log(`报告收尾：${cause.message}`); }
      report = agent.reportFile || undefined;
    }
  }
  process.send?.({ type: 'result', status: error ? 'failed' : 'passed', error, report, screenshot: screenshotFile }, () => process.exit(0));
});

function regressionStepName(node: string, input: Record<string, unknown>) {
  const action = node === 'action' && typeof input.name === 'string' ? input.name : node;
  if (action.toLowerCase() === 'runadbshell') {
    const params = input.params as { command?: unknown } | undefined;
    const command = String(input.command ?? params?.command ?? '');
    if (command.startsWith('input tap ')) return '点击';
    if (command.startsWith('input swipe ')) {
      const [, , x1, y1, x2, y2] = command.split(/\s+/);
      return x1 === x2 && y1 === y2 ? '长按' : '滑动';
    }
    const labels: Record<string, string> = { '3': '主页', '4': '返回', '66': '回车', '67': '退格', '187': '最近任务' };
    return labels[command.match(/^input keyevent (\d+)$/)?.[1] ?? ''] || '执行 ADB 命令';
  }
  if (action === 'sleep') return '等待';
  if (action === 'Input') return '输入文字';
  return action;
}
