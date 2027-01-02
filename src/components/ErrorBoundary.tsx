import React from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { reportClientErrorApi } from "../lib/aiClient";
import { getStoredUiLanguage } from "../i18n";

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const isEn = getStoredUiLanguage() === "en";
    return {
      hasError: true,
      message:
        error?.message ||
        (isEn
          ? "An unexpected error occurred in the interface."
          : "Se produjo un error inesperado en la interfaz."),
    };
  }

  componentDidCatch(error: Error) {
    void reportClientErrorApi({
      source: "client",
      area: "Interfaz",
      code: error?.name || "RENDER_ERROR",
      message: error?.message || "Error inesperado en pantalla.",
    });
  }

  render() {
    if (this.state.hasError) {
      const isEn = getStoredUiLanguage() === "en";
      return (
        <div className="flex min-h-dvh items-center justify-center bg-[var(--bg)] p-6 text-[var(--text)]">
          <div className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6">
            <div className="flex items-center gap-3 text-[var(--accent-bad)]">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <h1 className="text-lg font-semibold">
                {isEn ? "Something went wrong" : "Algo ha salido mal"}
              </h1>
            </div>
            <p className="mt-3 text-sm text-[var(--text-muted)] break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[var(--primary)] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[var(--primary-hover)]"
            >
              <RotateCcw className="h-4 w-4" />
              {isEn ? "Reload RedUni" : "Recargar RedUni"}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
