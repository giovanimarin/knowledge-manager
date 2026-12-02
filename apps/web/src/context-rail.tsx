import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

export function ContextRail({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const id = useId();
  const [collapsed, setCollapsed] = useState(
    () => matchMedia("(max-width: 680px)").matches,
  );
  useEffect(() => {
    const viewport = matchMedia("(max-width: 680px)");
    const synchronize = (event: MediaQueryListEvent) =>
      setCollapsed(event.matches);
    viewport.addEventListener("change", synchronize);
    return () => viewport.removeEventListener("change", synchronize);
  }, []);
  const [width, setWidth] = useState(244);
  const initial = useRef<{ x: number; width: number } | null>(null);
  const adjust = (next: number) =>
    setWidth(Math.round(Math.max(220, Math.min(340, next))));

  return (
    <aside
      aria-label={title}
      className="km-context"
      data-collapsed={collapsed}
      style={{ inlineSize: collapsed ? undefined : width }}
    >
      <div className="km-context-head">
        <span>{title}</span>
        <button
          type="button"
          className="km-icon-button"
          aria-label={collapsed ? "Expandir painel" : "Recolher painel"}
          aria-expanded={!collapsed}
          aria-controls={id}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? (
            <PanelLeftOpen size={16} />
          ) : (
            <PanelLeftClose size={16} />
          )}
        </button>
      </div>
      <div id={id} className="km-context-body" hidden={collapsed}>
        {children}
      </div>
      {!collapsed && (
        <div
          className="km-context-resize"
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-valuemin={220}
          aria-valuemax={340}
          aria-valuenow={width}
          aria-label="Largura do painel"
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            adjust(width + (event.key === "ArrowRight" ? 8 : -8));
          }}
          onPointerDown={(event) => {
            initial.current = { x: event.clientX, width };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (initial.current)
              adjust(initial.current.width + event.clientX - initial.current.x);
          }}
          onLostPointerCapture={() => {
            initial.current = null;
          }}
        />
      )}
    </aside>
  );
}
