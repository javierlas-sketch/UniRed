import React from "react";
import {
  BookOpen,
  ClipboardCheck,
  Flame,
  Moon,
  Settings,
  Sun,
} from "lucide-react";
import type { MainTab, Subject, ThemeMode } from "../types";
import { UniRedLogo } from "./UniRedLogo";

interface AppShellProps {
  activeTab: MainTab;
  onChangeTab: (tab: MainTab) => void;
  subjects: Subject[];
  activeSubject: Subject | null;
  onSelectSubject: (subjectId: string) => void;
  questionCount: number;
  unclassifiedCount: number;
  themeMode: ThemeMode;
  onToggleTheme: () => void;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{
  id: MainTab;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: "quiz",
    label: "Estudio y Examen",
    shortLabel: "Test",
    icon: ClipboardCheck,
  },
  {
    id: "subjects",
    label: "Asignaturas",
    shortLabel: "Asignaturas",
    icon: BookOpen,
  },
  {
    id: "settings",
    label: "Cuenta y Ajustes",
    shortLabel: "Cuenta",
    icon: Settings,
  },
];

export function AppShell({
  activeTab,
  onChangeTab,
  subjects,
  activeSubject,
  onSelectSubject,
  questionCount,
  unclassifiedCount,
  themeMode,
  onToggleTheme,
  children,
}: AppShellProps) {
  const streak = activeSubject?.streak ?? 0;

  return (
    <div className="flex min-h-dvh bg-[var(--bg)] text-[var(--text)]">
      {/* Barra lateral izquierda en escritorio */}
      <aside className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:border-r lg:border-[var(--border)] lg:bg-[var(--surface)] lg:sticky lg:top-0 lg:h-dvh">
        <div className="flex items-center gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <UniRedLogo size={34} />
          <span className="text-lg font-extrabold tracking-tight whitespace-nowrap">
            UniRed
          </span>
        </div>

        <nav className="flex flex-1 flex-col gap-1 p-3" aria-label="Navegación principal">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangeTab(item.id)}
                className={`flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl px-3.5 text-sm font-semibold transition-colors whitespace-nowrap ${
                  active
                    ? "bg-[var(--primary)] text-white"
                    : "text-[var(--text-muted)] hover:bg-[var(--surface2)] hover:text-[var(--text)]"
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className="h-[18px] w-[18px] shrink-0" />
                  <span>{item.label}</span>
                </span>
                {item.id === "subjects" && unclassifiedCount > 0 && (
                  <span
                    className={`rounded-md px-1.5 py-0.5 text-[11px] font-mono tabular-nums font-bold ${
                      active
                        ? "bg-white/20 text-white"
                        : "bg-[var(--accent-amber)]/15 text-[var(--accent-amber)]"
                    }`}
                  >
                    {unclassifiedCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[var(--border-subtle)] p-4 text-xs text-[var(--text-muted)]">
          <div className="flex items-center justify-between tabular-nums">
            <span>Preguntas en banco</span>
            <span className="font-mono font-semibold text-[var(--text)]">
              {questionCount}
              {activeSubject?.hasProceduralBank ? " + ∞" : ""}
            </span>
          </div>
          <div className="mt-1.5 flex items-center justify-between tabular-nums">
            <span>Racha actual</span>
            <span className="font-mono font-semibold text-[var(--accent-cyan)]">
              {streak}
            </span>
          </div>
        </div>
      </aside>

      {/* Columna principal */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Cabecera superior compacta */}
        <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur-md pt-safe">
          <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-3 sm:px-6">
            {/* Marca en móvil + selector de asignatura */}
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <div className="lg:hidden">
                <UniRedLogo size={30} />
              </div>
              <label htmlFor="hdr-subj" className="sr-only">
                Asignatura activa
              </label>
              <select
                id="hdr-subj"
                value={activeSubject?.id || ""}
                onChange={(e) => onSelectSubject(e.target.value)}
                disabled={subjects.length === 0}
                className="min-h-[40px] max-w-[260px] flex-1 truncate rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-xs font-bold text-[var(--text)] outline-none transition-colors focus:border-[var(--primary)] sm:max-w-xs sm:text-sm"
              >
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Contadores limpios sin cápsulas + tema */}
            <div className="flex shrink-0 items-center gap-3 sm:gap-5">
              <div className="hidden items-center gap-2 text-xs text-[var(--text-muted)] sm:flex">
                <span className="tabular-nums whitespace-nowrap">
                  <strong className="font-mono font-semibold text-[var(--text)]">
                    {questionCount}
                    {activeSubject?.hasProceduralBank ? "+∞" : ""}
                  </strong>{" "}
                  preg.
                </span>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 tabular-nums whitespace-nowrap">
                  <Flame className="h-3.5 w-3.5 text-[var(--accent-amber)]" />
                  <strong className="font-mono font-semibold text-[var(--text)]">
                    {streak}
                  </strong>
                </span>
              </div>

              <button
                type="button"
                onClick={onToggleTheme}
                aria-label={
                  themeMode === "dark"
                    ? "Cambiar a modo claro"
                    : "Cambiar a modo oscuro"
                }
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-xs font-semibold text-[var(--text)] transition-colors hover:border-[var(--primary)] whitespace-nowrap"
              >
                {themeMode === "dark" ? (
                  <>
                    <Sun className="h-4 w-4 text-[var(--accent-amber)]" />
                    <span className="hidden sm:inline">Claro</span>
                  </>
                ) : (
                  <>
                    <Moon className="h-4 w-4 text-[var(--primary)]" />
                    <span className="hidden sm:inline">Oscuro</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </header>

        {/* Contenido */}
        <main className="mx-auto w-full max-w-6xl flex-1 px-3 pt-4 pb-24 sm:px-6 sm:pt-6 lg:pb-10">
          {children}
        </main>
      </div>

      {/* Navegación inferior fija en móvil / tablet vertical */}
      <nav
        aria-label="Navegación inferior"
        className="fixed right-0 bottom-0 left-0 z-30 border-t border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur-md pb-safe lg:hidden"
      >
        <div className="grid grid-cols-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangeTab(item.id)}
                className={`relative flex min-h-[54px] flex-col items-center justify-center gap-1 text-[11px] font-semibold transition-colors ${
                  active ? "text-[var(--primary)]" : "text-[var(--text-muted)]"
                }`}
              >
                <Icon className="h-5 w-5" />
                <span className="whitespace-nowrap">{item.shortLabel}</span>
                {item.id === "subjects" && unclassifiedCount > 0 && (
                  <span className="absolute top-1.5 right-[24%] rounded-md bg-[var(--accent-amber)] px-1 text-[10px] font-mono font-bold text-[#0b1120] tabular-nums">
                    {unclassifiedCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
