import { useEffect, useState } from "react";

const entries = [
  { key: "wiki", label: "Wiki", shortcut: "1" },
  { key: "chat", label: "Chat web", shortcut: "2" },
  { key: "notifications", label: "Notificações", shortcut: "3" },
  { key: "knowledge", label: "Conhecimento", shortcut: "4", admin: true },
  { key: "company", label: "Administração", shortcut: "5", admin: true },
  { key: "account", label: "Minha conta", shortcut: "6" },
  { key: "channels", label: "Canais", shortcut: "7" },
] as const;

export type Workspace = (typeof entries)[number]["key"];

export function WorkspaceNavigation({
  current,
  onChange,
  admin,
}: {
  current: Workspace;
  onChange: (workspace: Workspace) => void;
  admin: boolean;
}) {
  const [search, setSearch] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    if (search && current === "wiki") {
      document.getElementById("km-wiki-search")?.focus();
      setSearch(false);
    }
  }, [current, search]);

  useEffect(() => {
    function navigate(event: KeyboardEvent) {
      if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey)
        return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("input, textarea, select, [contenteditable]")
      )
        return;
      if (event.code === "KeyF") {
        event.preventDefault();
        setSearch(true);
        onChange("wiki");
        return;
      }
      const entry = entries.find(
        (item) => "Digit" + item.shortcut === event.code,
      );
      if (!entry || ("admin" in entry && !admin)) return;
      event.preventDefault();
      onChange(entry.key);
    }
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  }, [admin, onChange]);

  return (
    <nav
      className="km-sidebar"
      aria-label="Área de trabalho"
      data-collapsed={collapsed}
    >
      <button
        type="button"
        aria-controls="km-workspace-links"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed(!collapsed)}
      >
        {collapsed ? "Mostrar navegação" : "Ocultar navegação"}
      </button>
      <div
        className="km-sidebar-links"
        id="km-workspace-links"
        hidden={collapsed}
      >
        <button
          type="button"
          aria-keyshortcuts="Alt+Shift+F"
          onClick={() => {
            setSearch(true);
            onChange("wiki");
          }}
        >
          Buscar documentos
        </button>
        {entries
          .filter((item) => admin || !("admin" in item))
          .map(({ key, label, shortcut }) => (
            <button
              type="button"
              key={key}
              aria-pressed={current === key}
              aria-keyshortcuts={"Alt+Shift+" + shortcut}
              onClick={() => onChange(key)}
            >
              {label}
            </button>
          ))}
      </div>
    </nav>
  );
}
