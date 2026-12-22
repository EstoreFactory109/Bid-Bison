import { App as AntdApp, ConfigProvider } from "antd";
import { useEffect } from "react";
import AppRoutes from "./app-routes";
import GlobalCommonContextProvider from "./commonContext";
import { getAntdTheme } from "./app/theme/antdTheme";
import { GlobalStyle } from "./app/theme/GlobalStyle";
import { ThemeProvider, useTheme } from "./app/theme/ThemeContext";
import { logger } from "./core/logging/logger";
import { NotificationInit } from "./core/notification/NotificationInit";
import { startEsfIdentitySync } from "./core/auth/esfIdentitySync";
// Side-effect import: registers every feature's demo fixtures with the gate in
// core/demo/demo-mode.ts. Tree-shaken out of nothing — the modules are tiny and the gate is
// inert unless the address asks for it.
import "./core/demo/fixtures";

function ThemedApp() {
  const { mode } = useTheme();

  useEffect(() => {
    if (import.meta.env.PROD || import.meta.env.VITE_APP_ENV === "STAGING") {
      logger.info("Production mode, debug logging suppressed");
    }
  }, []);

  // The person signed in on eStore Factory is the person here too (another tab, another app): see esfIdentitySync.
  useEffect(() => startEsfIdentitySync(), []);

  return (
    <ConfigProvider theme={getAntdTheme(mode)}>
      {/* AntdApp provides context-aware notification/message/modal APIs */}
      <AntdApp>
        <NotificationInit />
        <GlobalCommonContextProvider>
          <GlobalStyle />
          <AppRoutes />
        </GlobalCommonContextProvider>
      </AntdApp>
    </ConfigProvider>
  );
}

function App() {
  return (
    <ThemeProvider>
      <ThemedApp />
    </ThemeProvider>
  );
}

export default App;
