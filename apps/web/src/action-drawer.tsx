import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";

export function ActionDrawer({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  return (
    <dialog
      className="km-action-drawer"
      ref={dialog}
      onClose={onClose}
      aria-labelledby={titleId}
    >
      <header>
        <h4 id={titleId}>{title}</h4>
        <button
          className="km-icon-button"
          type="button"
          aria-label="Fechar painel de ações"
          onClick={() => dialog.current?.close()}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      {children}
    </dialog>
  );
}
