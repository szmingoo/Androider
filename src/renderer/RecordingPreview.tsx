import React, { useEffect, useRef } from 'react';
import type { RegressionFrame, RegressionInput } from '../shared/regression';

type Point = [number, number];
type Scroll = { type: 'scroll'; point: Point; axis: 0 | 1; delta: number };
export type RecordingCommand = RegressionInput | Scroll;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const label = '点击、长按、拖动或滚动。点击手机输入框后可直接键入或粘贴。右键返回，中键回到主页。';

function relativePoint(event: { clientX: number; clientY: number }, image: HTMLImageElement): Point {
  const box = image.getBoundingClientRect();
  return [clamp((event.clientX - box.left) / box.width, 0, 1), clamp((event.clientY - box.top) / box.height, 0, 1)];
}

export function toDeviceInput(command: RecordingCommand): RegressionInput {
  if (command.type !== 'scroll') return command;
  const { point, axis, delta } = command;
  const distance = clamp(Math.abs(delta) / 550, 0.10, 0.65);
  const start: Point = [clamp(point[0], 0.06, 0.94), clamp(point[1], 0.06, 0.94)];
  start[axis] = delta > 0 ? clamp(start[axis], 0.06 + distance, 0.94) : clamp(start[axis], 0.06, 0.94 - distance);
  const end: Point = [...start];
  end[axis] -= Math.sign(delta) * distance;
  return { type: 'gesture', start, end, duration: 240 };
}

export function RecordingPreview({ frame, onCommand }: { frame: RegressionFrame; onCommand: (command: RecordingCommand) => void }) {
  const image = useRef<HTMLImageElement>(null);
  const keyboard = useRef<HTMLTextAreaElement>(null);
  const pointer = useRef<{ point: Point; started: number; id: number }>(null);
  const composing = useRef(false);

  useEffect(() => {
    const preview = image.current!;
    function scroll(event: WheelEvent) {
      if (event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      const axis = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? 0 : 1;
      const delta = axis === 0 ? event.deltaX : event.deltaY;
      const box = preview.getBoundingClientRect();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (axis === 0 ? box.width : box.height) : 1;
      if (delta) onCommand({ type: 'scroll', point: relativePoint(event, preview), axis, delta: delta * unit });
    }
    preview.addEventListener('wheel', scroll, { passive: false });
    return () => preview.removeEventListener('wheel', scroll);
  }, [onCommand]);

  function flushText() {
    const input = keyboard.current;
    if (!input?.value || composing.current) return;
    const value = input.value;
    input.value = '';
    onCommand({ type: 'text', value });
  }

  return <>
    <img ref={image} src={frame.image} draggable={false} alt="MuMu 实时画面" title={label}
      onPointerDown={event => {
        if (event.button === 1) { event.preventDefault(); return; }
        if (event.button !== 0 || pointer.current) return;
        event.preventDefault();
        pointer.current = { point: relativePoint(event, event.currentTarget), started: performance.now(), id: event.pointerId };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onLostPointerCapture={() => { pointer.current = null; }}
      onPointerCancel={() => { pointer.current = null; }}
      onPointerUp={event => {
        const start = pointer.current;
        if (!start || start.id !== event.pointerId) return;
        pointer.current = null;
        const end = relativePoint(event, event.currentTarget);
        flushText();
        onCommand({ type: 'gesture', start: start.point, end, duration: performance.now() - start.started });
        const input = keyboard.current!;
        const surface = input.parentElement!.getBoundingClientRect();
        input.style.left = `${clamp(event.clientX - surface.left, 0, surface.width - 2)}px`;
        input.style.top = `${clamp(event.clientY - surface.top, 0, surface.height - 20)}px`;
        input.focus({ preventScroll: true });
      }}
      onContextMenu={event => { event.preventDefault(); onCommand({ type: 'key', key: 'back' }); }}
      onAuxClick={event => {
        if (event.button !== 1) return;
        event.preventDefault();
        onCommand({ type: 'key', key: 'home' });
      }}/>
    <textarea ref={keyboard} className="regression-preview-keyboard" aria-label="MuMu 预览键盘输入" aria-description={label}
      autoComplete="off" spellCheck={false} maxLength={4000}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; queueMicrotask(flushText); }}
      onInput={event => { if (!(event.nativeEvent as InputEvent).isComposing) flushText(); }}
      onBlur={flushText}
      onKeyDown={event => {
        if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
        const key = event.key === 'Backspace' ? 'delete' : event.key === 'Enter' ? 'enter' : event.key === 'Escape' ? 'back' : undefined;
        if (!key) return;
        event.preventDefault();
        flushText();
        onCommand({ type: 'key', key });
      }}/>
  </>;
}
