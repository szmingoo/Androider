import React, { useEffect, useState } from 'react';
import { ArrowRight, Loader2 } from 'lucide-react';
import type { CaseResult, Run } from '../shared/types';

const phases = { preparing: '准备执行', launching: '启动应用', executing: '执行步骤', asserting: '验证结果', finishing: '保存报告' };

export function currentActivity(result: CaseResult) {
  const progress = result.progress;
  if (!progress) return '正在执行操作步骤…';
  const step = progress.step && progress.totalSteps ? ` · 第 ${progress.step}/${progress.totalSteps} 步` : '';
  return `${phases[progress.phase]}${step} · ${progress.message}`;
}

function counts(run: Run) {
  const active = run.results.filter(r => r.status === 'running');
  const pending = run.results.filter(r => r.status === 'pending').length;
  const done = run.results.length - active.length - pending;
  return { active, pending, done, percent: Math.floor(done / Math.max(1, run.results.length) * 100) };
}

function Elapsed({ run }: { run: Run }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (run.status !== 'running') return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [run.id, run.status]);
  const seconds = Math.max(0, Math.floor(((run.finishedAt ? Date.parse(run.finishedAt) : now) - Date.parse(run.startedAt)) / 1000));
  return <span className="run-elapsed">已用时 {seconds >= 60 ? `${Math.floor(seconds / 60)} 分 ` : ''}{seconds % 60} 秒</span>;
}

function ProgressBar({ run, done }: { run: Run; done: number }) {
  const percent = Math.floor(done / Math.max(1, run.results.length) * 100);
  return <div className="progress-track" role="progressbar" aria-label="执行进度" aria-valuemin={0} aria-valuemax={Math.max(1, run.results.length)} aria-valuenow={done} aria-valuetext={`已处理 ${done} / ${run.results.length} 项，${percent}%`}><div style={{ width: `${percent}%` }}/></div>;
}

export function RunProgressBanner({ run, onOpen }: { run: Run; onOpen: () => void }) {
  const { active, pending, done, percent } = counts(run);
  const current = active[0];
  return <section className="run-banner" aria-label="当前执行进度">
    {run.persistenceWarning && <p className="error-banner" role="status">{run.persistenceWarning}</p>}
    <div className="run-banner-heading"><Loader2 size={17} className="spin"/><strong>测试执行中</strong><span>已处理 {done} / {run.results.length} 项</span><b>{percent}%</b><Elapsed run={run}/><button className="button" onClick={onOpen}>查看执行进度<ArrowRight size={14}/></button></div>
    <ProgressBar run={run} done={done}/>
    <div className="run-banner-detail"><span>执行中 {active.length} · 等待中 {pending}</span><p title={current ? `${current.deviceId} · 用例 #${current.id} · ${currentActivity(current)}` : undefined}>{current ? `${current.deviceId} · 用例 #${current.id} · ${currentActivity(current)}${active.length > 1 ? `（另有 ${active.length - 1} 项执行中）` : ''}` : pending ? '正在调度执行任务…' : '正在整理执行结果和报告…'}</p></div>
  </section>;
}

export function RunProgressSummary({ run, status }: { run: Run; status: string }) {
  const { active, pending, done, percent } = counts(run);
  const skipped = run.results.filter(r => r.status === 'skipped').length;
  const cancelled = run.results.filter(r => r.status === 'cancelled').length;
  return <>
    <div className="run-stats"><div><span>已处理 · {percent}%</span><strong>{done}<small> / {run.results.length}</small></strong></div><div><span>通过</span><strong className="success-text">{run.results.filter(r => r.status === 'passed').length}</strong></div><div><span>失败</span><strong className="error-text">{run.results.filter(r => r.status === 'failed').length}</strong></div><div><span>状态</span><strong className="run-state">{status}</strong></div></div>
    <div className="run-progress-meta"><span>执行中 {active.length} · 等待中 {pending} · 未执行 {skipped} · 已停止 {cancelled}</span><Elapsed run={run}/></div>
    <ProgressBar run={run} done={done}/>
  </>;
}
