import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { useLanguage } from "../i18n";

export interface DialogConfig {
  title: string;
  message: string;
  confirmLabel?: string;
  secondaryLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  inputLabel?: string;
  inputDefault?: string;
  inputPlaceholder?: string;
  selectLabel?: string;
  selectOptions?: Array<{ value: string; label: string }>;
  selectDefault?: string;
}

export interface DialogResult {
  action: "confirm" | "secondary" | "cancel";
  inputValue: string;
  selectValue: string;
}

export function ConfirmDialog({
  config,
  onResolve,
}: {
  config: DialogConfig | null;
  onResolve: (result: DialogResult) => void;
}) {
  const { tr } = useLanguage();
  const [inputVal, setInputVal] = useState("");
  const [selectVal, setSelectVal] = useState("");

  useEffect(() => {
    if (config) {
      setInputVal(config.inputDefault ?? "");
      setSelectVal(
        config.selectDefault ?? config.selectOptions?.[0]?.value ?? ""
      );
    }
  }, [config]);

  useEffect(() => {
    if (!config) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onResolve({ action: "cancel", inputValue: "", selectValue: "" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [config, onResolve]);

  if (!config) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="unired-dialog-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 text-[var(--text)] shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <h2 id="unired-dialog-title" className="text-base font-bold">
            {config.title}
          </h2>
          <button
            type="button"
            onClick={() =>
              onResolve({ action: "cancel", inputValue: "", selectValue: "" })
            }
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--surface2)] hover:text-[var(--text)]"
            aria-label={tr("Cerrar", "Close")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-2 text-sm leading-relaxed text-[var(--text-muted)] whitespace-pre-wrap">
          {config.message}
        </p>

        {config.inputLabel !== undefined && (
          <div className="mt-4">
            <label className="mb-1.5 block text-xs font-semibold text-[var(--text-muted)]">
              {config.inputLabel}
            </label>
            <input
              type="text"
              autoFocus
              value={inputVal}
              onChange={(e) => setInputVal(e.target.value)}
              placeholder={config.inputPlaceholder}
              onKeyDown={(e) => {
                if (e.key === "Enter" && inputVal.trim()) {
                  onResolve({
                    action: "confirm",
                    inputValue: inputVal.trim(),
                    selectValue: selectVal,
                  });
                }
              }}
              className="min-h-[44px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-sm text-[var(--text)] outline-none focus:border-[var(--primary)]"
            />
          </div>
        )}

        {config.selectOptions && config.selectOptions.length > 0 && (
          <div className="mt-4">
            {config.selectLabel && (
              <label className="mb-1.5 block text-xs font-semibold text-[var(--text-muted)]">
                {config.selectLabel}
              </label>
            )}
            <select
              value={selectVal}
              onChange={(e) => setSelectVal(e.target.value)}
              className="min-h-[44px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-sm text-[var(--text)] outline-none focus:border-[var(--primary)]"
            >
              {config.selectOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={() =>
              onResolve({ action: "cancel", inputValue: "", selectValue: "" })
            }
            className="min-h-[42px] rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-sm font-semibold text-[var(--text)] transition-colors hover:bg-[var(--surface3)] whitespace-nowrap"
          >
            {config.cancelLabel || tr("Cancelar", "Cancel")}
          </button>

          {config.secondaryLabel && (
            <button
              type="button"
              onClick={() =>
                onResolve({
                  action: "secondary",
                  inputValue: inputVal.trim(),
                  selectValue: selectVal,
                })
              }
              className="min-h-[42px] rounded-xl border border-[var(--primary)] bg-[var(--surface2)] px-4 text-sm font-semibold text-[var(--primary)] transition-colors hover:bg-[var(--surface3)] whitespace-nowrap"
            >
              {config.secondaryLabel}
            </button>
          )}

          <button
            type="button"
            onClick={() =>
              onResolve({
                action: "confirm",
                inputValue: inputVal.trim(),
                selectValue: selectVal,
              })
            }
            className={`min-h-[42px] rounded-xl px-4 text-sm font-semibold text-white transition-opacity hover:opacity-90 whitespace-nowrap ${
              config.danger ? "bg-[var(--accent-bad)]" : "bg-[var(--primary)]"
            }`}
          >
            {config.confirmLabel || tr("Confirmar", "Confirm")}
          </button>
        </div>
      </div>
    </div>
  );
}
