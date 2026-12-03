import React, { useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw, Search } from 'lucide-react';
import type { DeviceLogBuffer, DeviceLogSnapshot } from '../shared/types';

export function DeviceLogs({ deviceId }: { deviceId: string }) {
  const [buffer, setBuffer] = useState<DeviceLogBuffer>('recent');
  const [snapshot, setSnapshot] = useState<DeviceLogSnapshot>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [automatic, setAutomatic] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const automaticRef = useRef(true);
  const followRef = useRef(true);
  const logRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      setLoading(true);
      try {
        const next = await window.api.deviceLogs(deviceId, buffer);
        if (!cancelled) { setSnapshot(next); setError(''); }
      } catch (cause: any) {
        if (!cancelled) {
          setError(String(cause?.message || cause).replace(/^Error invoking remote method '[^']+': Error: /, ''));
          automaticRef.current = false; setAutomatic(false);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
          if (automaticRef.current) timer = setTimeout(() => { if (automaticRef.current) void read(); }, 2000);
        }
      }
    }
    void read();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [deviceId, buffer, refresh]);

  const current = snapshot?.deviceId === deviceId && snapshot.buffer === buffer ? snapshot : undefined;
  const text = current?.text || '';
  const displayed = query.trim() ? text.split('\n').filter(line => line.toLowerCase().includes(query.trim().toLowerCase())).join('\n') : text;
  useEffect(() => { if (followRef.current && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [displayed]);

  return <div className="device-logs">
    <div className="device-log-toolbar">
      <select aria-label="日志范围" value={buffer} disabled={loading} onChange={event => { followRef.current = true; setBuffer(event.target.value as DeviceLogBuffer); }}><option value="recent">近期日志</option><option value="crash">崩溃日志</option></select>
      <label className="checkbox-label"><input type="checkbox" checked={automatic} onChange={event => {
        const enabled = event.target.checked;
        automaticRef.current = enabled; setAutomatic(enabled);
        if (enabled && !loading) setRefresh(previous => previous + 1);
      }}/>自动刷新</label>
      <button className="button" disabled={loading} onClick={() => setRefresh(previous => previous + 1)}>{loading ? <Loader2 size={14} className="spin"/> : <RefreshCw size={14}/>}刷新日志</button>
    </div>
    <div className="search-box device-log-search"><Search size={15}/><input aria-label="搜索运行日志" placeholder="输入关键字筛选日志" value={query} onChange={event => { followRef.current = true; setQuery(event.target.value); }}/></div>
    <div className="device-log-meta"><span>{automatic ? '自动刷新中 · 每 2 秒更新' : '自动刷新已暂停'}</span><span>{current ? `更新于 ${new Date(current.capturedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : loading ? '正在读取…' : '尚未读取到日志'}</span></div>
    {error && <div className="error-banner" role="alert">读取实例日志失败：{error} 可检查实例连接后重试。</div>}
    <pre ref={logRef} className="log-view device-log-view" aria-label="实例运行日志" aria-busy={loading} onScroll={event => { const log = event.currentTarget; followRef.current = log.scrollHeight - log.scrollTop - log.clientHeight < 40; }}>{displayed || (loading && !current ? '正在读取实例日志…' : query.trim() && text ? '没有匹配的日志。' : current ? buffer === 'crash' ? '当前崩溃日志缓冲区为空。' : '当前日志缓冲区为空。' : '暂未读取到日志。')}</pre>
    <p className="device-log-hint">显示此实例日志缓冲区最近 1000 条记录。{current?.truncated && '日志较长，已截取末尾内容。'}{buffer === 'crash' ? '崩溃记录可能来自此前的运行。' : '包含应用、系统和崩溃日志。'}</p>
  </div>;
}
