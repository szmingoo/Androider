import type { CaseResult, Run } from './types';

export type CaseStatusTone = 'idle' | 'waiting' | 'running' | 'passed' | 'failed' | 'partial' | 'stopped' | 'skipped';

export interface CaseExecutionStatus {
  label: string;
  tone: CaseStatusTone;
  detail: string;
}

const statusLabels: Record<CaseResult['status'], string> = {
  pending: '等待中',
  running: '执行中',
  passed: '通过',
  failed: '失败',
  cancelled: '已停止',
  skipped: '未执行'
};

function summarize(results: CaseResult[], startedAt?: string): CaseExecutionStatus {
  const detail = [
    startedAt ? `开始时间 ${startedAt}` : '',
    ...results.map(result => `${result.deviceId}：${statusLabels[result.status]}`)
  ].filter(Boolean).join('\n');
  const count = (status: CaseResult['status']) => results.filter(result => result.status === status).length;
  const passed = count('passed');
  const failed = count('failed');

  if (count('running')) return { label: '执行中', tone: 'running', detail };
  if (failed) return { label: passed ? '部分失败' : '失败', tone: passed ? 'partial' : 'failed', detail };
  if (count('cancelled')) return { label: passed ? '部分停止' : '已停止', tone: 'stopped', detail };
  if (count('skipped')) return { label: '未执行', tone: 'skipped', detail };
  if (passed && passed === results.length) return { label: '通过', tone: 'passed', detail };
  return { label: count('pending') ? '等待中' : '未执行', tone: count('pending') ? 'waiting' : 'idle', detail };
}

/**
 * 取用例最近一次执行状态：正在执行的运行优先，其次最近一次已结束的运行。
 * 同一用例在多台设备执行时按失败 > 停止 > 跳过 > 通过的优先级聚合。
 */
export function caseExecutionStatus(id: number, runs: Run[], active?: Run): CaseExecutionStatus {
  const current = active?.status === 'running' ? active.results.filter(result => result.id === id) : [];
  if (current.length) return summarize(current);

  const finished = runs.find(run => run.status !== 'running' && run.results.some(result => result.id === id));
  if (!finished) return { label: '未执行', tone: 'idle', detail: '暂无执行记录' };
  return summarize(finished.results.filter(result => result.id === id), finished.startedAt);
}
