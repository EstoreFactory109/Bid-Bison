import React from "react";
import ReactDOM from "react-dom/client";
import "./app/styles/tailwind.css";
import App from "./App";
import ErrorBoundary from "./component/error-boundary/ErrorBoundary";

const root = ReactDOM.createRoot(document.getElementById("root")!);
root.render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);

// The start-up splash (index.html) leaves once the app has drawn its first screen.
requestAnimationFrame(() => requestAnimationFrame(() => window.__bbBoot?.ready()));
