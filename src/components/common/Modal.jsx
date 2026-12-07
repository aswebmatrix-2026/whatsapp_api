"use client";

import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { useBodyScrollLock } from "@/hooks/useBodyScrollLock";
import Button from "./Button";
import { cn } from "@/lib/utils/classNames";
import "./Modal.css";

/** Accessible dialog: focus moves in, Escape and backdrop close it, page scroll is locked. */
export default function Modal({ open, title, onClose, children, footer, size = "md", closeDisabled = false }) {
  const ref = useRef(null);
  useEscapeKey(() => !closeDisabled && onClose?.(), open);
  useBodyScrollLock(open);
  useEffect(() => {
    if (open) ref.current?.focus();
  }, [open]);
  if (!open) return null;
  return (
    <div className="modal__backdrop" onMouseDown={(e) => e.target === e.currentTarget && !closeDisabled && onClose?.()}>
      <div className={cn("modal", `modal--${size}`)} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <header className="modal__header">
          <h2 className="modal__title">{title}</h2>
          <button type="button" className="modal__close" onClick={onClose} disabled={closeDisabled} aria-label="Close"><X size={20} aria-hidden="true" /></button>
        </header>
        <div className="modal__body">{children}</div>
        {footer && <footer className="modal__footer">{footer}</footer>}
      </div>
    </div>
  );
}

/** Yes/no dialog for risky actions. `danger` colours the confirm button red. */
export function ConfirmDialog({ open, title, children, confirmLabel = "Confirm", danger = false, loading = false, onConfirm, onClose, disabled = false }) {
  return (
    <Modal open={open} title={title} onClose={onClose} closeDisabled={loading} size="sm"
      footer={<><Button variant="secondary" onClick={onClose} disabled={loading}>Cancel</Button><Button variant={danger ? "danger" : "primary"} onClick={onConfirm} loading={loading} disabled={disabled}>{confirmLabel}</Button></>}>
      {children}
    </Modal>
  );
}
