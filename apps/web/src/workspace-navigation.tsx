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

const icons: Record<Workspace | "search", string> = {
  wiki: "M4 4h7a3 3 0 0 1 3 3v13a3 3 0 0 0-3-3H4z M14 7a3 3 0 0 1 3-3h3v13h-3a3 3 0 0 0-3 3",
  chat: "M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-1-2V7a2 2 0 0 1 2-2z",
  notifications: "M5 17h14l-2-3V9a5 5 0 0 0-10 0v5z M10 20h4",
  knowledge: "M4 6h16v4H4z M4 14h16v4H4z M8 8h.01 M8 16h.01",
  company: "M4 5h16 M4 12h16 M4 19h16 M8 3v4 M16 10v4 M10 17v4",
  account: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0z M4 21a8 6 0 0 1 16 0",
  channels:
    "M4 4h6v6H4z M14 14h6v6h-6z M10 7h5a2 2 0 0 1 2 2v5 M7 10v5a2 2 0 0 0 2 2h5",
  search: "M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0z M14.5 14.5 21 21",
};

function NavigationIcon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.55"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}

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
        className="km-sidebar-toggle"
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
          <NavigationIcon name="search" />
          <span>Buscar documentos</span>
          <kbd aria-hidden="true">⇧ F</kbd>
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
              <NavigationIcon name={key} />
              <span>{label}</span>
            </button>
          ))}
      </div>
    </nav>
  );
}
