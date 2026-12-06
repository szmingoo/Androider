import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export function Modal({ title, subtitle, wide, className, onClose, children, footer }: {
  title: string; subtitle?: string; wide?: boolean; className?: string; onClose: () => void; children: ReactNode; footer?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const dialog = ref.current!;
    const cancel = (event: Event) => { event.preventDefault(); onCloseRef.current(); };
    dialog.showModal();
    dialog.addEventListener('cancel', cancel);
    return () => { dialog.removeEventListener('cancel', cancel); dialog.close(); };
  }, []);
  return <dialog ref={ref} aria-label={title} className={`modal ${wide ? 'wide' : ''} ${className || ''}`.trim()}>
    <header className="modal-head"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>
      <button className="icon-button" aria-label="关闭" onClick={onClose}><X size={20}/></button></header>
    <div className="modal-body">{children}</div>{footer && <footer className="modal-footer">{footer}</footer>}
  </dialog>;
}
