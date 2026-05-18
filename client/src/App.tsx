import { ConfigProvider } from "antd";
import { useEffect } from "react";
import AppRoutes from "./app-routes";
import GlobalCommonContextProvider from "./commonContext";
import { getAntdTheme } from "./app/theme/antdTheme";
import { GlobalStyle } from "./app/theme/GlobalStyle";
import { ThemeProvider, useTheme } from "./app/theme/ThemeContext";
import { logger } from "./core/logging/logger";

function ThemedApp() {
  const { mode } = useTheme();

  useEffect(() => {
    if (import.meta.env.PROD || import.meta.env.VITE_APP_ENV === "STAGING") {
      logger.info("Production mode — debug logging suppressed");
    }
  }, []);

  return (
    <ConfigProvider theme={getAntdTheme(mode)}>
      <GlobalCommonContextProvider>
        <GlobalStyle />
        <AppRoutes />
      </GlobalCommonContextProvider>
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
