import type { AndroidAgent } from '@midscene/android';
import type { UiSnapshot } from './android-ui';

const isMissingTarget = (error: unknown) => {
  const message = String((error as Error)?.message || error);
  return !/AI call error|AI model request failed|failed to call AI model service|ADB 操作失败/i.test(message)
    && /ANDROIDER_TARGET_NOT_VISIBLE|failed to locate element|Element not found/i.test(message);
};

/** Retry only actions whose target could not be located; never retry an action
 * that ran, a failed assertion, a model protocol error or a device failure. */
export async function actWithAutoScroll(agent: AndroidAgent, target: string, action: () => Promise<unknown>, log: (message: string) => void, captureUi?: () => Promise<UiSnapshot>) {
  let lastError: unknown;
  try { await action(); return; } catch (error) {
    if (!isMissingTarget(error)) throw error;
    lastError = error;
  }
  const snapshot = async () => {
    const ui = await captureUi?.().catch(() => undefined);
    return {
      fingerprint: ui?.nodes.length ? JSON.stringify(ui.nodes) : await agent.interface.screenshotBase64(),
      scrollable: ui?.nodes.length && ui.scrollAreas ? ui.scrollAreas.length > 0 : undefined
    };
  };
  let before = await snapshot();
  if (before.scrollable !== false) {
    // Search down first, then back towards the top for targets above the initial
    // viewport. Stable UI bounds/text stop a direction even on animated pages.
    for (const direction of ['down', 'up'] as const) {
      for (let attempt = 1; attempt <= 6; attempt++) {
        const message = `目标“${target}”暂不可见，自动向${direction === 'down' ? '下' : '上'}滚动查找（${attempt}/6）`;
        log(message);
        await agent.recordToReport('自动滚动查找', { content: message });
        // No locate prompt: the off-screen target and the direction are not
        // visible container locators. Each action retry gets a fresh screenshot.
        await agent.aiScroll(undefined, { direction, scrollType: 'singleAction' });
        const after = await snapshot();
        if (before.fingerprint === after.fingerprint) {
          log(`页面已无法继续向${direction === 'down' ? '下' : '上'}滚动。`);
          break;
        }
        before = after;
        try { await action(); log(`已找到“${target}”，继续执行。`); return; } catch (error) {
          if (!isMissingTarget(error)) throw error;
          lastError = error;
        }
        if (after.scrollable === false) break;
      }
    }
  }
  const reason = String((lastError as Error)?.message || lastError).replace('ANDROIDER_TARGET_NOT_VISIBLE: ', '');
  throw new Error(`未找到目标控件“${target}”：${before.scrollable === false ? '当前页面没有可滚动区域' : '自动滚动查找已结束'}。${reason}`, { cause: lastError });
}
