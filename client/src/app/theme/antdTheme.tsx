import { theme } from "antd";
import { brand, font, getThemeTokens, ThemeMode } from "./tokens";

export const getAntdTheme = (mode: ThemeMode) => {
  const t = getThemeTokens(mode);
  return {
    token: {
      fontFamily: font.family,
      colorPrimary: brand.primary,
      colorPrimaryHover: brand.primaryHover,
      colorPrimaryActive: brand.primaryActive,
      colorBgBase: t.appBg,
      colorBgContainer: t.surface,
      colorBgElevated: t.surfaceRaised,
      colorBorder: t.border,
      colorBorderSecondary: t.borderStrong,
      colorText: t.textPrimary,
      colorTextSecondary: t.textSecondary,
      colorTextTertiary: t.textMuted,
      colorTextDisabled: t.textDisabled,
      colorSuccess: brand.success,
      colorWarning: brand.warning,
      colorError: brand.error,
      colorInfo: brand.info,
      borderRadius: 8,
      borderRadiusLG: 12,
      borderRadiusSM: 4,
    },
    algorithm: mode === "dark" ? theme.darkAlgorithm : theme.defaultAlgorithm,
  };
};

// Backward-compat static export (dark)
export const antdTheme = getAntdTheme("dark");
