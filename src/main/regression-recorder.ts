import { Document, isMap, isScalar, isSeq, parseDocument } from 'yaml';
import sharp from 'sharp';
import { activeDisplay, adbCommand, screenshot, type ActiveDisplay } from './adb';
import type { AndroidDevice } from '@midscene/android';
import type { RegressionFrame, RegressionImage, RegressionInput } from '../shared/regression';

type Screen = { width: number; height: number };
type RecordedAction = { flow: Record<string, unknown>; screen?: Screen; wait: number };
const keyCodes = { back: 4, home: 3, recent: 187, enter: 66, delete: 67 } as const;
const viewportComment = /(?:^|\n)\s*androider-screen:\s*(\d+)x(\d+)\s*(?:$|\n)/;

export async function captureRegressionImage(adbPath: string, deviceId: string, displayToken?: string): Promise<RegressionImage> {
  const image = await screenshot(adbPath, deviceId, displayToken);
  const width = image.readUInt32BE(16), height = image.readUInt32BE(20);
  const preview = await sharp(image).resize(900, 900, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
  return { width, height, image: 'data:image/jpeg;base64,' + preview.toString('base64') };
}

function point(value: [number, number], screen: Screen) {
  if (!Array.isArray(value) || value.length !== 2 || value.some(coordinate => !Number.isFinite(coordinate) || coordinate < 0 || coordinate > 1)) {
    throw new Error('屏幕坐标无效。');
  }
  return [Math.min(screen.width - 1, Math.round(value[0] * screen.width)), Math.min(screen.height - 1, Math.round(value[1] * screen.height))];
}

export class RegressionRecorder {
  private screen?: Screen;
  private device?: AndroidDevice;
  private actions: RecordedAction[] = [];
  private lastActionAt?: number;
  private busy = false;
  private capture?: Promise<RegressionFrame>;
  private display?: ActiveDisplay;
  private displayCheckedAt = 0;

  constructor(private adbPath: string, private deviceId: string) {}

  private async currentDisplay(): Promise<ActiveDisplay | undefined> {
    const now = Date.now();
    if (!this.displayCheckedAt || now - this.displayCheckedAt >= 1500) {
      this.display = await activeDisplay(this.adbPath, this.deviceId);
      this.displayCheckedAt = now;
    }
    return this.display;
  }

  frame() {
    if (this.capture) return this.capture;
    this.capture = (async () => {
      const display = await this.currentDisplay();
      const preview = await captureRegressionImage(this.adbPath, this.deviceId, display?.token);
      this.screen = { width: preview.width, height: preview.height };
      return { ...preview, actions: this.actions.length };
    })().finally(() => { this.capture = undefined; });
    return this.capture;
  }

  async input(input: RegressionInput) {
    if (this.busy) throw new Error('上一条 Android 操作尚未完成。');
    if (!input || typeof input !== 'object') throw new Error('无法识别录制操作。');
    if (this.actions.length >= 2000) throw new Error('单条回归脚本最多录制 2000 个操作，请先停止并保存。');
    this.busy = true;
    const wait = this.lastActionAt === undefined ? 0 : Date.now() - this.lastActionAt;
    let action: RecordedAction;
    try {
      switch (input.type) {
        case 'gesture': {
          if (!this.screen) throw new Error('请等待 MuMu 画面加载后再操作。');
          const screen = this.screen;
          const start = point(input.start, screen);
          const end = point(input.end, screen);
          if (!Number.isFinite(input.duration) || input.duration < 0) throw new Error('手势时长无效。');
          const duration = Math.max(100, Math.min(10000, Math.round(input.duration)));
          const moved = Math.hypot(end[0] - start[0], end[1] - start[1]) >= 12;
          const args = moved || duration >= 550
            ? ['swipe', ...start.map(String), ...(moved ? end : start).map(String), String(duration)]
            : ['tap', ...start.map(String)];
          await this.runInput(args);
          action = { flow: { runAdbShell: 'input ' + args.join(' ') }, screen, wait };
          break;
        }
        case 'key': {
          const code = Object.hasOwn(keyCodes, input.key) ? keyCodes[input.key] : undefined;
          if (code === undefined) throw new Error('暂不支持此 Android 按键。');
          const args = ['keyevent', String(code)];
          await this.runInput(args);
          action = { flow: { runAdbShell: 'input ' + args.join(' ') }, wait };
          break;
        }
        case 'text': {
          if (typeof input.value !== 'string' || !input.value || input.value.length > 4000 || input.value.includes('\0')) throw new Error('请输入 1–4000 个字符。');
          const device = await this.androidDevice();
          await device.inputPrimitives.keyboard.typeText(input.value, { autoDismissKeyboard: false, replace: false });
          action = { flow: { aiInput: '', value: input.value, mode: 'typeOnly', autoDismissKeyboard: false }, wait };
          break;
        }
        default: throw new Error('无法识别录制操作。');
      }
      this.actions.push(action);
      this.lastActionAt = Date.now();
    } finally { this.busy = false; }
  }

  private async runInput(args: string[]) {
    const display = await this.currentDisplay();
    // Motion events default to display 0; the app may be on another MuMu screen.
    const command = display ? ['input', '-d', String(display.index), ...args] : ['input', ...args];
    return adbCommand(this.adbPath, ['-s', this.deviceId, 'shell', ...command], 15000);
  }

  private async androidDevice() {
    if (!this.device) {
      const { AndroidDevice } = await import('@midscene/android');
      const port = process.env.ANDROID_ADB_SERVER_PORT;
      this.device = new AndroidDevice(this.deviceId, {
        androidAdbPath: this.adbPath,
        ...(port ? { remoteAdbPort: Number(port), remoteAdbHost: process.env.ANDROID_ADB_SERVER_HOST || '127.0.0.1' } : {})
      });
    }
    return this.device;
  }

  async launch(packageName: string) {
    try { await (await this.androidDevice()).launch(packageName); }
    catch (cause) { throw new Error(`无法启动应用 ${packageName}。请检查实例连接和应用的启动入口。`, { cause }); }
  }

  yaml(name: string, packageName?: string) {
    this.assertIdle();
    if (!this.actions.length) throw new Error('请先在 MuMu 画面上录制至少一个操作。');
    const flows = this.actions.flatMap(action => action.wait >= 250
      ? [{ flow: { sleep: action.wait } }, action]
      : [action]);
    const document = new Document({ android: packageName ? { launch: packageName } : {}, tasks: [{ name, flow: flows.map(item => item.flow) }] });
    for (const [index, action] of flows.entries()) {
      if (!('screen' in action) || !action.screen) continue;
      const node = document.getIn(['tasks', 0, 'flow', index, 'runAdbShell'], true);
      if (isScalar(node)) node.comment = ' androider-screen: ' + action.screen.width + 'x' + action.screen.height;
    }
    return document.toString();
  }

  assertIdle() { if (this.busy) throw new Error('请等待当前 Android 操作完成。'); }
  async close() { await this.device?.destroy(); }
}

// 回放改写：坐标缩放到目标实例，并让所有 input 命令打到应用所在 display。
// MuMu 多开时应用常不在 display 0，input 默认打 display 0（桌面）会导致回放看似没操作。
export function playbackRegressionGestures(yaml: string, target: { width: number; height: number }, displayIndex?: number) {
  const document = parseDocument(yaml);
  const tasks = document.get('tasks', true);
  if (!isSeq(tasks)) return yaml;
  const validDisplay = Number.isInteger(displayIndex) && displayIndex! > 0 ? displayIndex : undefined;
  for (const task of tasks.items) {
    const flow = isMap(task) && task.get('flow', true);
    if (!isSeq(flow)) continue;
    for (const item of flow.items) {
      const node = isMap(item) && item.get('runAdbShell', true);
      if (!isScalar(node) || typeof node.value !== 'string') continue;
      const raw = node.value as string;
      if (!/^input\s/.test(raw)) continue;
      // 已带 -d 的命令不再改写；仅处理录制器生成的标准 input 命令。
      if (/(?:^|\s)-d\s/.test(raw)) continue;
      const reference = node.comment?.match(viewportComment);
      const command = raw.match(/^input (tap|swipe) (\d+) (\d+)(?: (\d+) (\d+) (\d+))?$/);
      let next = raw;
      if (reference && command && (command[1] === 'swipe') === Boolean(command[4])) {
        const width = Number(reference[1]);
        const height = Number(reference[2]);
        if (!width || !height || (width > height) !== (target.width > target.height)) throw new Error('录制与回放实例的屏幕方向不同。请将目标实例切换到录制时的方向。');
        const x = (value: string) => Math.min(target.width - 1, Math.round(Number(value) * target.width / width));
        const y = (value: string) => Math.min(target.height - 1, Math.round(Number(value) * target.height / height));
        const start = [x(command[2]), y(command[3])];
        const coordinates = command[1] === 'swipe' ? [...start, x(command[4]), y(command[5]), command[6]] : start;
        next = 'input ' + command[1] + ' ' + coordinates.join(' ');
      }
      node.value = validDisplay ? next.replace(/^input\s+/, `input -d ${validDisplay} `) : next;
    }
  }
  return document.toString();
}

export function scaleRegressionGestures(yaml: string, target: Screen) {
  return playbackRegressionGestures(yaml, target);
}
