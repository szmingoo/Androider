import React, { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import type { InstalledApplication } from '../shared/types';

export function PackagePicker({ label, apps, loading, value, onChange, disabled, hint, clearable, required, fieldLabel }: {
  label: string; apps: InstalledApplication[]; loading: boolean; value: string; onChange: (name: string) => void;
  disabled?: boolean; hint?: string; clearable?: boolean; required?: boolean; fieldLabel?: string;
}) {
  const id = useId();
  const listId = id + '-list';
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [index, setIndex] = useState(-1);
  const canClear = clearable && Boolean(value);
  const matches = apps.filter(app => app.packageName.toLowerCase().includes(filter.toLowerCase()));
  function showAll() { setFilter(''); setIndex(-1); setOpen(true); }
  function choose(name: string) { onChange(name); setOpen(false); setIndex(-1); }
  useEffect(() => { if (list.current) list.current.scrollTop = 0; }, [filter, open]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  useEffect(() => {
    if (open && index >= 0) list.current?.children[index]?.scrollIntoView({ block: 'nearest' });
  }, [open, index]);
  return <div className="field package-picker" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <label htmlFor={id}>{fieldLabel ?? '应用（APK 包名）'}{required && <span className="required-mark" aria-hidden="true"> *</span>}</label>
    <div className={`package-picker-input${canClear ? ' has-clear' : ''}`}>
      <input id={id} aria-label={label} ref={input} role="combobox" aria-autocomplete="list" autoComplete="off" disabled={disabled} aria-required={required}
        aria-expanded={open && !disabled} aria-controls={listId} aria-activedescendant={open && matches[index] ? listId + '-' + index : undefined}
        placeholder={loading ? '正在读取应用…' : '搜索或选择已安装应用'} value={value} onClick={showAll}
        onChange={event => { onChange(event.target.value); setFilter(event.target.value); setIndex(-1); setOpen(true); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') { setOpen(false); setIndex(-1); return; }
          if (event.key === 'Enter' && open && matches[index]) { event.preventDefault(); choose(matches[index].packageName); return; }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) { showAll(); setIndex(event.key === 'ArrowDown' ? 0 : apps.length - 1); }
            else setIndex(event.key === 'ArrowDown' ? Math.min(index + 1, matches.length - 1) : index < 0 ? matches.length - 1 : Math.max(0, index - 1));
          } else if (open && index >= 0 && ['Home', 'End'].includes(event.key)) {
            event.preventDefault(); setIndex(event.key === 'Home' ? 0 : matches.length - 1);
          }
        }}/>
      {canClear && <button type="button" className="icon-button package-picker-clear" aria-label="清空包名" title="清空包名" disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={() => {
        input.current?.focus(); choose(''); setFilter('');
      }}><X size={14}/></button>}
      <button type="button" className="icon-button" aria-label="显示全部应用" aria-expanded={open && !disabled} disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={() => {
        input.current?.focus(); if (open && !filter) setOpen(false); else showAll();
      }}><ChevronDown size={16}/></button>
    </div>
    {open && !disabled && <div ref={list} id={listId} className="package-list" role="listbox" tabIndex={-1} aria-label="已安装应用包名" onMouseDown={event => {
      if (event.target !== event.currentTarget) event.preventDefault();
    }}>
      {matches.map((app, i) => <div key={app.packageName} id={listId + '-' + i} role="option" aria-selected={app.packageName === value} className={i === index ? 'is-active' : ''} onClick={() => choose(app.packageName)}>{app.packageName}</div>)}
      {!matches.length && <small>{loading ? '正在读取应用…' : '没有匹配的应用'}</small>}
    </div>}
    {hint && <small>{hint}</small>}
  </div>;
}
