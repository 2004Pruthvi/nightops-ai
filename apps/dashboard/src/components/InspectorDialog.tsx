import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';

interface InspectorDialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
}

export function InspectorDialog({ title, onClose, children }: Readonly<InspectorDialogProps>) {
  const headingId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const dismissed = useRef(false);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const previous = element.ownerDocument.activeElement;
    opener.current = previous instanceof HTMLElement ? previous : null;
    dismissed.current = false;
    if (typeof element.showModal === 'function') element.showModal();
    else element.setAttribute('open', '');
    closeButton.current?.focus();
    return () => { closeAndRestore(element, opener.current); };
  }, []);

  function dismiss() {
    if (dismissed.current) return;
    dismissed.current = true;
    if (dialog.current) closeAndRestore(dialog.current, opener.current);
    onClose();
  }

  return <dialog ref={dialog} className="inspector-dialog" closedby="any" aria-labelledby={headingId}
    onCancel={(event) => { event.preventDefault(); dismiss(); }}
    onClose={(event) => { if (!event.currentTarget.open) dismiss(); }}
    onKeyDown={(event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault(); dismiss();
      }
    }}
    onClick={(event) => {
      const element = event.currentTarget;
      if (event.target !== element) return;
      const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
      if (!width || !height || event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) dismiss();
    }}>
    <div className="inspector-content">
      <header className="inspector-header split"><h1 id={headingId}>{title}</h1>
        <button className="button inspector-close" type="button" ref={closeButton} onClick={dismiss}>Close</button>
      </header>
      <div className="inspector-body">{children}</div>
    </div>
  </dialog>;
}

function closeAndRestore(element: HTMLDialogElement, opener: HTMLElement | null) {
  if (element.open) {
    if (typeof element.close === 'function') element.close();
    else element.removeAttribute('open');
  }
  if (opener?.isConnected && element.ownerDocument.activeElement !== opener) opener.focus();
}
