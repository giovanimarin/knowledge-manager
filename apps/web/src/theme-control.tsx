import { useEffect, useState } from "react";

type Theme = "system" | "light" | "dark";
const key = "km.appearance";

function savedTheme(): Theme {
  try {
    const value = localStorage.getItem(key);
    if (value === "light" || value === "dark") return value;
  } catch {
    // The system theme remains available when storage is restricted.
  }
  return "system";
}

export function ThemeControl() {
  const [theme, setTheme] = useState<Theme>(savedTheme);

  useEffect(() => {
    document.documentElement.dataset.kmTheme = theme;
    try {
      localStorage.setItem(key, theme);
    } catch {
      // The current preference still applies for this visit.
    }
  }, [theme]);

  return (
    <label className="km-theme">
      Tema
      <select
        aria-label="Tema"
        value={theme}
        onChange={(event) => setTheme(event.currentTarget.value as Theme)}
      >
        <option value="system">Sistema</option>
        <option value="light">Claro</option>
        <option value="dark">Escuro</option>
      </select>
    </label>
  );
}
