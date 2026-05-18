import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { brand, getThemeTokens, ThemeMode } from "./tokens";

interface ThemeContextValue {
  mode: ThemeMode;
  toggleTheme: () => void;
  setThemeMode: (mode: ThemeMode) => void;
}

const STORAGE_KEY = "bid_bison_theme_mode";

export const ThemeContext = createContext<ThemeContextValue>({
  mode: "dark",
  toggleTheme: () => {},
  setThemeMode: () => {},
});

export const useTheme = () => useContext(ThemeContext);

const applyCssVars = (mode: ThemeMode) => {
  const t = getThemeTokens(mode);
  const s = document.body.style;
  s.setProperty("--color-primary", brand.primary);
  s.setProperty("--color-primary-hover", brand.primaryHover);
  s.setProperty("--color-primary-active", brand.primaryActive);
  s.setProperty("--color-primary-soft", t.primarySoft);
  s.setProperty("--color-app-bg", t.appBg);
  s.setProperty("--color-surface", t.surface);
  s.setProperty("--color-surface-raised", t.surfaceRaised);
  s.setProperty("--color-surface-muted", t.surfaceMuted);
  s.setProperty("--color-border", t.border);
  s.setProperty("--color-border-strong", t.borderStrong);
  s.setProperty("--color-text-primary", t.textPrimary);
  s.setProperty("--color-text-secondary", t.textSecondary);
  s.setProperty("--color-text-muted", t.textMuted);
  s.setProperty("--color-text-disabled", t.textDisabled);
  s.setProperty("--color-hover-bg", t.hoverBg);
  s.setProperty("--color-sidebar-bg", t.sidebarBg);
  s.setProperty("--color-sidebar-hover", t.sidebarHover);
  s.setProperty("--color-sidebar-active", t.sidebarActive);
  s.setProperty("--color-sidebar-sub-active", t.sidebarSubActive);
  s.setProperty("--color-sidebar-active-text", t.sidebarActiveText);
  s.setProperty("--color-sidebar-text", t.sidebarText);
  document.body.setAttribute("data-theme", mode);
  document.documentElement.setAttribute("data-bs-theme", mode);
};

export const ThemeProvider = ({ children }: { children: React.ReactNode }) => {
  const [mode, setMode] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === "light" ? "light" : "dark";
  });

  // useLayoutEffect runs synchronously before paint — prevents flash
  useLayoutEffect(() => {
    applyCssVars(mode);
  }, [mode]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, mode);
  }, [mode]);

  const toggleTheme = () => setMode((m) => (m === "dark" ? "light" : "dark"));
  const setThemeMode = (m: ThemeMode) => setMode(m);

  return (
    <ThemeContext.Provider value={{ mode, toggleTheme, setThemeMode }}>
      {children}
    </ThemeContext.Provider>
  );
};
