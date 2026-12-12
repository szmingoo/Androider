import type { StabilityOptions } from './types';

export function validExplorationLogin(login: StabilityOptions['login']): login is NonNullable<StabilityOptions['login']> {
  return !!login && typeof login.username === 'string' && login.username.trim().length > 0 && typeof login.password === 'string' && login.password.length > 0;
}

export function validOptionalExplorationLogin(login: StabilityOptions['login']): boolean {
  return login === undefined ||
    (!!login && typeof login.username === 'string' && login.username.trim() === '' && login.password === '') ||
    validExplorationLogin(login);
}

export const explorationStillEvents = 100;
export const explorationCrudLabels = { create: '新建', save: '保存', edit: '编辑', delete: '删除' } as const;
export type ExplorationCrudStep = keyof typeof explorationCrudLabels;
export function formatExplorationCrud(verified: readonly ExplorationCrudStep[] = []) {
  return (Object.keys(explorationCrudLabels) as ExplorationCrudStep[]).map(step =>
    `${explorationCrudLabels[step]} ${verified.includes(step) ? '已验证' : '未验证'}`).join(' · ');
}

const crudPhaseLabels: Record<string, string> = {
  seek: '查找新建入口', create_form: '填写新建表单', create_saved: '确认新建结果',
  open_edit: '打开编辑入口', edit_form: '填写编辑表单', edit_saved: '确认编辑结果',
  open_delete: '打开删除入口', delete_result: '确认删除结果'
};

export function formatCrudAbandon(abandon?: { phase: string; reason?: string; stalled?: number; detail?: string }) {
  if (!abandon) return '';
  const phase = crudPhaseLabels[abandon.phase] || abandon.phase;
  const reason = abandon.reason ? (crudPhaseLabels[abandon.reason] || abandon.reason) : '未明原因';
  const tail = abandon.detail ? `（${abandon.detail}）` : '';
  return `业务流程引导在「${phase}」阶段停止，原因：${reason}${tail}`;
}
export const explorationEndLabels = {
  coverage: '连续多个事件未发现新界面',
  figma: '已覆盖全部 Figma 设计目标',
  time: '达到测试时长',
  events: '达到探索事件上限',
  manual: '手动停止'
} as const;
