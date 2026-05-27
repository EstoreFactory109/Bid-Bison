import { App as AntdApp, ConfigProvider } from "antd";
import { useEffect } from "react";
import AppRoutes from "./app-routes";
import GlobalCommonContextProvider from "./commonContext";
import { getAntdTheme } from "./app/theme/antdTheme";
import { GlobalStyle } from "./app/theme/GlobalStyle";
import { ThemeProvider, useTheme } from "./app/theme/ThemeContext";
import { logger } from "./core/logging/logger";
import { NotificationInit } from "./core/notification/NotificationInit";

function ThemedApp() {
  const { mode } = useTheme();

  useEffect(() => {
    if (import.meta.env.PROD || import.meta.env.VITE_APP_ENV === "STAGING") {
      logger.info("Production mode — debug logging suppressed");
    }
  }, []);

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
