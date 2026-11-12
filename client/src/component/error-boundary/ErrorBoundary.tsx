/**
 * ErrorBoundary.tsx
 *
 * Catches unhandled React render errors so a single component crash cannot
 * bring down the entire application.  Without this, any unhandled JS exception
 * during a render cycle produces a blank white screen with no recovery path.
 *
 * Usage (already wired in main.tsx):
 *   <ErrorBoundary>
 *     <App />
 *   </ErrorBoundary>
 *
 * ErrorBoundary MUST be a class component — React hooks cannot catch errors.
 */

import { Component, type ErrorInfo, type ReactNode } from "react";
import { reloadOnceForChunkError } from "./chunk-reload";

interface Props {
  children: ReactNode;
  /** Optional custom fallback UI.  Receives error + reset handler. */
  fallback?: (error: Error, reset: () => void) => ReactNode;
  /** When this value changes (e.g. the route path), a caught error is cleared. */
  resetKey?: unknown;
}

interface State {
  hasError: boolean;
  error:    Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    if (reloadOnceForChunkError(error)) return;
    console.error("[ErrorBoundary] Uncaught render error:", error, info.componentStack);
  }

  componentDidUpdate(prevProps: Props): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null });
    }
  }

  handleReset = (): void => {
    this.setState({ hasError: false, error: null });
  };

  render(): ReactNode {
    const { hasError, error } = this.state;

    if (!hasError || !error) return this.props.children;

    // If a custom fallback was provided, use it
    if (this.props.fallback) {
      return this.props.fallback(error, this.handleReset);
    }

    // Default fallback UI
    return (
      <div
        style={{
          display:        "flex",
          flexDirection:  "column",
          alignItems:     "center",
          justifyContent: "center",
          minHeight:      "100vh",
          padding:        "2rem",
          fontFamily:     "system-ui, sans-serif",
          background:     "#f5f5f5",
          textAlign:      "center",
        }}
      >
        <div
          style={{
            maxWidth:     "480px",
            background:   "#ffffff",
            borderRadius: "8px",
            padding:      "2.5rem",
            boxShadow:    "0 2px 16px rgba(0,0,0,0.08)",
          }}
        >
          <div style={{ fontSize: "3rem", marginBottom: "1rem" }}>⚠️</div>
          <h2 style={{ margin: "0 0 0.75rem", color: "#1a1a1a" }}>
            Something went wrong
          </h2>
          <p style={{ color: "#666", marginBottom: "1.5rem", lineHeight: 1.5 }}>
            An unexpected error occurred. Please try reloading the page.
            If the problem persists, contact support.
          </p>
          <details
            style={{
              textAlign:    "left",
              marginBottom: "1.5rem",
              background:   "#f8f8f8",
              borderRadius: "4px",
              padding:      "0.75rem",
              cursor:       "pointer",
              fontSize:     "0.8rem",
              color:        "#888",
            }}
          >
            <summary style={{ marginBottom: "0.5rem", fontWeight: 600 }}>
              Error details
            </summary>
            <pre style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
              {error.message}
            </pre>
          </details>
          <div style={{ display: "flex", gap: "0.75rem", justifyContent: "center" }}>
            <button
              onClick={() => window.location.reload()}
              style={{
                padding:      "0.6rem 1.5rem",
                background:   "#1677ff",
                color:        "#fff",
                border:       "none",
                borderRadius: "6px",
                cursor:       "pointer",
                fontWeight:   600,
                fontSize:     "0.9rem",
              }}
            >
              Reload page
            </button>
            <button
              onClick={this.handleReset}
              style={{
                padding:      "0.6rem 1.5rem",
                background:   "#fff",
                color:        "#666",
                border:       "1px solid #d9d9d9",
                borderRadius: "6px",
                cursor:       "pointer",
                fontSize:     "0.9rem",
              }}
            >
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
