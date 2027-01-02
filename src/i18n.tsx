import React, { createContext, useCallback, useContext, useEffect, useState } from "react";

export type UiLanguage = "es" | "en";

const UI_LANG_STORAGE_KEY = "reduni_ui_lang";

export function getStoredUiLanguage(): UiLanguage {
  if (typeof window === "undefined") return "es";
  try {
    const raw = window.localStorage.getItem(UI_LANG_STORAGE_KEY);
    return raw === "en" ? "en" : "es";
  } catch {
    return "es";
  }
}

export function saveUiLanguage(lang: UiLanguage): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(UI_LANG_STORAGE_KEY, lang);
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function formatDecimal(val: number, digits: number, lang: UiLanguage): string {
  const fixed = val.toFixed(digits);
  return lang === "en" ? fixed : fixed.replace(".", ",");
}

interface LanguageContextValue {
  lang: UiLanguage;
  setLang: (next: UiLanguage) => void;
  isEn: boolean;
  /** Inline bilingual helper: tr("Español", "English") */
  tr: (es: string, en: string) => string;
}

const LanguageContext = createContext<LanguageContextValue>({
  lang: "es",
  setLang: () => {},
  isEn: false,
  tr: (es) => es,
});

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<UiLanguage>(() => getStoredUiLanguage());

  const setLang = useCallback((next: UiLanguage) => {
    setLangState(next);
    saveUiLanguage(next);
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const tr = useCallback((es: string, en: string) => (lang === "en" ? en : es), [lang]);

  return (
    <LanguageContext.Provider value={{ lang, setLang, isEn: lang === "en", tr }}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage(): LanguageContextValue {
  return useContext(LanguageContext);
}

export function LanguageToggle({
  compact = false,
  className = "",
}: {
  compact?: boolean;
  className?: string;
}) {
  const { lang, setLang, tr } = useLanguage();
  return (
    <div
      role="group"
      aria-label={tr("Idioma de la web", "Interface language")}
      className={`inline-flex items-center rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-0.5 text-xs ${className}`}
    >
      {(
        [
          { id: "es" as const, short: "ES", full: "Español" },
          { id: "en" as const, short: "EN", full: "English" },
        ]
      ).map((opt) => {
        const active = lang === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => setLang(opt.id)}
            aria-pressed={active}
            title={opt.full}
            className={`rounded-[9px] font-semibold transition-colors whitespace-nowrap ${
              compact ? "min-h-[28px] px-2 text-[11px]" : "min-h-[32px] px-2.5 text-xs"
            } ${
              active
                ? "bg-[var(--surface)] text-[var(--text)] shadow-xs"
                : "text-[var(--text-muted)] hover:text-[var(--text)]"
            }`}
          >
            {compact ? opt.short : opt.full}
          </button>
        );
      })}
    </div>
  );
}
