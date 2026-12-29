import {
  Bell,
  BookOpen,
  Cable,
  Database,
  MessageCircle,
  Search,
  Settings2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ActionButton, Help } from "./module-experience";
import { Brand } from "./access-design";
import { ThemeControl } from "./theme-control";

const entries = [
  { key: "wiki", label: "Wiki", shortcut: "1", Icon: BookOpen },
  { key: "chat", label: "Chat web", shortcut: "2", Icon: MessageCircle },
  {
    key: "knowledge",
    label: "Conhecimento",
    shortcut: "4",
    Icon: Database,
  },
  { key: "channels", label: "Canais", shortcut: "7", Icon: Cable },
  {
    key: "company",
    label: "Administração",
    shortcut: "5",
    Icon: Settings2,
    admin: true,
  },
] as const;

export type Workspace =
  | (typeof entries)[number]["key"]
  | "notifications"
  | "account"
  | "home"
  | "platform";

export function WorkspaceNavigation({
  current,
  onChange,
  admin,
  billing,
  organization,
  profile,
}: {
  current: Workspace;
  onChange: (workspace: Workspace) => void;
  admin: boolean;
  // Whoever may only see the bills enters the administration for that.
  billing: boolean;
  organization: string;
  profile: string;
}) {
  const [search, setSearch] = useState(false);
  const tabs = useRef<HTMLDivElement>(null);
  const [indicator, setIndicator] = useState({ left: 0, width: 0 });
  useEffect(() => {
    const bar = tabs.current;
    if (!bar) return;
    const active = bar.querySelector<HTMLButtonElement>(
      'button[aria-pressed="true"]',
    );
    function measure() {
      setIndicator({
        left: active?.offsetLeft ?? 0,
        width: active?.offsetWidth ?? 0,
      });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    if (active) observer.observe(active);
    return () => observer.disconnect();
  }, [current, admin]);
  useEffect(() => {
    if (!search || current !== "wiki") return;
    const target = document.getElementById("km-wiki-search");
    if (target && target.closest("[hidden]")) {
      target
        .closest(".km-context")
        ?.querySelector<HTMLButtonElement>('[aria-expanded="false"]')
        ?.click();
      requestAnimationFrame(() => target.focus());
    } else target?.focus();
    setSearch(false);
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
      if (event.code === "Digit3" || event.code === "Digit6") {
        event.preventDefault();
        onChange(event.code === "Digit3" ? "notifications" : "account");
        return;
      }
      const entry = entries.find(
        (item) => "Digit" + item.shortcut === event.code,
      );
      if (!entry || ("admin" in entry && !admin && !billing)) return;
      event.preventDefault();
      onChange(entry.key);
    }
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  }, [admin, billing, onChange]);

  return (
    <nav className="km-global-bar" aria-label="Área de trabalho">
      <div className="km-global-brand">
        <button
          type="button"
          aria-label="Página inicial"
          onClick={() => onChange("home")}
        >
          <Brand />
        </button>
        <span title={organization}>{organization}</span>
      </div>
      <div
        className="km-module-tabs km-sliding-tabs"
        ref={tabs}
        data-active={indicator.width > 0}
      >
        <span
          aria-hidden="true"
          className="km-tab-indicator"
          style={{
            transform: "translateX(" + indicator.left + "px)",
            width: indicator.width,
          }}
        />
        {entries
          .filter((item) => admin || billing || !("admin" in item))
          .map(({ key, label, shortcut, Icon }) => (
            <button
              type="button"
              key={key}
              aria-label={label}
              aria-pressed={current === key}
              aria-keyshortcuts={"Alt+Shift+" + shortcut}
              title={label}
              onClick={() => onChange(key)}
            >
              <Icon size={16} aria-hidden="true" />
              <span>{key === "chat" ? "Chat" : label}</span>
            </button>
          ))}
      </div>
      <div className="km-global-utilities">
        <ActionButton
          kind="icon"
          className="km-icon-button"
          type="button"
          aria-label="Buscar documentos"
          title="Buscar documentos"
          aria-keyshortcuts="Alt+Shift+F"
          onClick={() => {
            setSearch(true);
            onChange("wiki");
          }}
        >
          <Search size={17} aria-hidden="true" />
        </ActionButton>
        <ActionButton
          kind="icon"
          className="km-icon-button"
          type="button"
          aria-label="Notificações"
          title="Notificações"
          aria-pressed={current === "notifications"}
          onClick={() => onChange("notifications")}
        >
          <Bell size={17} aria-hidden="true" />
        </ActionButton>
        <Help
          initial={
            current === "wiki"
              ? "Espaços"
              : current === "chat"
                ? "Citações"
                : current === "knowledge"
                  ? "Fontes"
                  : current === "channels"
                    ? "Canais"
                    : current === "company" || current === "platform"
                      ? "Permissões"
                      : current === "notifications"
                        ? "Notificações"
                        : current === "account"
                          ? "Conta e acesso"
                          : ""
          }
        />
        <ThemeControl />
        <button
          className="km-profile-button"
          type="button"
          aria-label="Minha conta"
          title={profile}
          aria-pressed={current === "account"}
          onClick={() => onChange("account")}
        >
          {profile.trim().slice(0, 1).toUpperCase() || "•"}
        </button>
      </div>
    </nav>
  );
}
