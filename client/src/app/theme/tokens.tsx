export type ThemeMode = "dark" | "light";

export const brand = {
  primary: "#E5484D",
  primaryHover: "#DC3E42",
  primaryActive: "#B92B31",
  success: "#12B76A",
  warning: "#F79009",
  error: "#E5484D",
  info: "#2E90FA",
};

export const darkTokens = {
  appBg: "#0E1116",
  surface: "#151922",
  surfaceRaised: "#1B202A",
  surfaceMuted: "#242A35",
  border: "#2E3542",
  borderStrong: "#3A4352",
  textPrimary: "#F8FAFC",
  textSecondary: "#D5DAE1",
  textMuted: "#9AA4B2",
  textDisabled: "#6F7887",
  primarySoft: "rgba(229, 72, 77, 0.12)",
  primarySoftStrong: "rgba(229, 72, 77, 0.18)",
  hoverBg: "rgba(255, 255, 255, 0.06)",
  sidebarBg: "#151922",
  sidebarHover: "rgba(255, 255, 255, 0.06)",
  sidebarActive: "rgba(229, 72, 77, 0.12)",
  sidebarSubActive: "rgba(229, 72, 77, 0.08)",
  sidebarActiveText: "#F8FAFC",
  sidebarText: "#9AA4B2",
};

export const lightTokens = {
  appBg: "#F7F8FA",
  surface: "#FFFFFF",
  surfaceRaised: "#F2F4F7",
  surfaceMuted: "#EEF2F6",
  border: "#E2E8F0",
  borderStrong: "#CBD5E1",
  textPrimary: "#18202F",
  textSecondary: "#475569",
  textMuted: "#64748B",
  textDisabled: "#94A3B8",
  primarySoft: "#FFF1F1",
  primarySoftStrong: "#FEE4E2",
  hoverBg: "#F8FAFC",
  sidebarBg: "#FFFFFF",
  sidebarHover: "#F8FAFC",
  sidebarActive: "#FFF1F1",
  sidebarSubActive: "#FFF1F1",
  sidebarActiveText: "#18202F",
  sidebarText: "#64748B",
};

export type ThemeTokens = typeof darkTokens;

export const getThemeTokens = (mode: ThemeMode): ThemeTokens =>
  mode === "dark" ? darkTokens : lightTokens;

// Backward-compat: used by any file that still imports `colors` directly
export const colors = {
  ...brand,
  ...darkTokens,
};

export const font = {
  family: "Inter, Helvetica, sans-serif",
  sizes: { xs: "11px", sm: "12px", base: "13px", md: "14px", lg: "16px" },
};

export const radius = { sm: "4px", md: "6px", lg: "8px", xl: "12px" };
export const spacing = { xs: "4px", sm: "8px", md: "12px", lg: "16px", xl: "24px" };
