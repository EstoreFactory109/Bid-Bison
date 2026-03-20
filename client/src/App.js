import { ConfigProvider, theme } from "antd";
import AppRoutes from "./app-routes";
import GlobalCommonContextProvider from "./commonContext";
import { useEffect } from "react";
import { GlobalDebug } from "./core";
import { AppStyleWrapper } from "./app-style";
function App() {
  useEffect(() => {
    (import.meta.env.PROD || import.meta.env.VITE_APP_ENV === "STAGING") &&
      GlobalDebug(false);
  }, []);

  return (
    <ConfigProvider
      theme={{
        token: {
          // fontFamily: "Poppins, sans-serif",
          fontFamily: "Inter, Helvetica, sans-serif",
          colorPrimary: "#e6332a",
          colorPrimaryHover: "#c52820",
        },
        algorithm: theme.darkAlgorithm,
      }}
    >
      <GlobalCommonContextProvider>
        <AppStyleWrapper />
        <AppRoutes />
      </GlobalCommonContextProvider>
    </ConfigProvider>
  );
}

export default App;
