import React, { useEffect, useState } from "react";
import {
  BookOpen,
  ClipboardCheck,
  Flame,
  Moon,
  Settings,
  Sun,
  X,
} from "lucide-react";
import type { MainTab, Subject, ThemeMode } from "../types";
import { UniRedLogo, UniRedWordmark } from "./UniRedLogo";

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
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: "quiz",
    label: "Estudio y Examen",
    icon: ClipboardCheck,
  },
  {
    id: "subjects",
    label: "Asignaturas",
    icon: BookOpen,
  },
  {
    id: "settings",
    label: "Cuenta y Ajustes",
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
  const [drawerOpen, setDrawerOpen] = useState(false);
  const streak = activeSubject?.streak ?? 0;
  const activeNavLabel =
    NAV_ITEMS.find((i) => i.id === activeTab)?.label ?? "Estudio y Examen";

  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen]);

  const handleSelectTab = (tab: MainTab) => {
    onChangeTab(tab);
    setDrawerOpen(false);
  };

  const handleSelectSubject = (subjectId: string) => {
    onSelectSubject(subjectId);
    setDrawerOpen(false);
  };

  return (
    <div className="flex min-h-dvh flex-col bg-[var(--bg)] text-[var(--text)]">
      {/* Fondo oscurecido al desplegar el menú lateral */}
      {drawerOpen && (
        <div
          aria-hidden="true"
          onClick={() => setDrawerOpen(false)}
          className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[1px] transition-opacity duration-200"
        />
      )}

      {/* Menú lateral izquierdo desplegable */}
      <aside
        id="unired-drawer"
        aria-label="Menú lateral de navegación"
        aria-hidden={!drawerOpen}
        className={`fixed inset-y-0 left-0 z-50 flex w-72 max-w-[82vw] flex-col border-r border-[var(--border)] bg-[var(--surface)] shadow-xl transition-transform duration-200 ease-out pt-safe pb-safe ${
          drawerOpen
            ? "translate-x-0 pointer-events-auto"
            : "-translate-x-full pointer-events-none"
        }`}
      >
        <div className="flex h-14 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4">
          <button
            type="button"
            onClick={() => setDrawerOpen(false)}
            aria-label="Cerrar menú lateral"
            className="flex items-center gap-2.5 rounded-xl px-1.5 py-1 transition-colors hover:bg-[var(--surface2)]"
          >
            <UniRedLogo size={26} />
            <UniRedWordmark className="text-[22px] leading-none" />
          </button>

          <button
            type="button"
            onClick={() => setDrawerOpen(false)}
            aria-label="Cerrar menú"
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-muted)] transition-colors hover:bg-[var(--surface2)] hover:text-[var(--text)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-1 flex-col overflow-y-auto px-3 py-4">
          <nav className="flex flex-col gap-1" aria-label="Navegación principal">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  tabIndex={drawerOpen ? 0 : -1}
                  onClick={() => handleSelectTab(item.id)}
                  className={`flex min-h-[42px] w-full items-center justify-between gap-3 rounded-xl px-3 text-sm transition-colors whitespace-nowrap ${
                    active
                      ? "bg-[var(--surface2)] font-semibold text-[var(--primary)]"
                      : "font-medium text-[var(--text-muted)] hover:bg-[var(--surface2)]/70 hover:text-[var(--text)]"
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="h-[18px] w-[18px] shrink-0" />
                    <span>{item.label}</span>
                  </span>
                  {item.id === "subjects" && unclassifiedCount > 0 && (
                    <span className="rounded-md bg-[var(--accent-amber)]/15 px-1.5 py-0.5 font-mono text-[11px] font-bold text-[var(--accent-amber)] tabular-nums">
                      {unclassifiedCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {subjects.length > 0 && (
            <div className="mt-6 border-t border-[var(--border-subtle)] pt-4">
              <p className="px-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Asignaturas
              </p>
              <div className="mt-2 flex flex-col gap-0.5">
                {subjects.map((s) => {
                  const isCurrent = s.id === activeSubject?.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      tabIndex={drawerOpen ? 0 : -1}
                      onClick={() => handleSelectSubject(s.id)}
                      title={s.name}
                      className={`relative flex min-h-[36px] w-full items-center rounded-r-lg py-1 pr-3 pl-3.5 text-left text-xs transition-colors ${
                        isCurrent
                          ? "font-semibold text-[var(--text)]"
                          : "font-medium text-[var(--text-muted)] hover:bg-[var(--surface2)]/60 hover:text-[var(--text)]"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`absolute top-1.5 bottom-1.5 left-0 w-[2.5px] rounded-full transition-colors ${
                          isCurrent
                            ? "bg-[var(--accent-teal)]"
                            : "bg-transparent"
                        }`}
                      />
                      <span className="truncate">{s.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="border-t border-[var(--border-subtle)] px-5 py-3.5 text-xs text-[var(--text-muted)]">
          <div className="flex items-center justify-between tabular-nums">
            <span>Banco activo</span>
            <span className="font-mono font-semibold text-[var(--text)]">
              {questionCount}
              {activeSubject?.hasProceduralBank ? " + ∞" : ""}
            </span>
          </div>
          <div className="mt-1.5 flex items-center justify-between tabular-nums">
            <span>Racha actual</span>
            <span className="inline-flex items-center gap-1 font-mono font-semibold text-[var(--accent-amber)]">
              <Flame className="h-3.5 w-3.5" />
              {streak}
            </span>
          </div>
        </div>
      </aside>

      {/* Cabecera superior compacta con logo desplegable */}
      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)]/92 backdrop-blur-md pt-safe">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-3 sm:px-6">
          <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3.5">
            <button
              type="button"
              onClick={() => setDrawerOpen((prev) => !prev)}
              aria-controls="unired-drawer"
              aria-expanded={drawerOpen}
              aria-label={drawerOpen ? "Cerrar menú de navegación" : "Abrir menú de navegación"}
              title="Abrir menú"
              className="relative -ml-1.5 inline-flex min-h-[40px] shrink-0 items-center gap-2 rounded-xl px-2 py-1 transition-colors hover:bg-[var(--surface2)] focus-visible:outline-2 focus-visible:outline-[var(--primary)]"
            >
              <UniRedLogo size={25} />
              <UniRedWordmark className="hidden text-[21px] leading-none sm:inline" />
              {unclassifiedCount > 0 && !drawerOpen && (
                <span
                  aria-label={`${unclassifiedCount} preguntas por revisar`}
                  className="absolute top-1.5 right-1 h-2 w-2 rounded-full bg-[var(--accent-amber)]"
                />
              )}
            </button>

            <span
              className="hidden h-5 w-px bg-[var(--border)] sm:block"
              aria-hidden="true"
            />

            {/* Selector rápido de asignatura en pantallas estrechas */}
            <label htmlFor="hdr-subj" className="sr-only">
              Asignatura activa
            </label>
            <select
              id="hdr-subj"
              value={activeSubject?.id || ""}
              onChange={(e) => onSelectSubject(e.target.value)}
              disabled={subjects.length === 0}
              className="min-h-[36px] max-w-[230px] flex-1 truncate rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-xs font-semibold text-[var(--text)] outline-none transition-colors focus:border-[var(--primary)] sm:max-w-xs sm:text-sm md:hidden"
            >
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>

            {/* Ruta actual limpia en tablet/escritorio */}
            <div className="hidden min-w-0 items-center gap-2 text-sm md:flex">
              <span className="text-[var(--text-muted)] whitespace-nowrap">
                {activeNavLabel}
              </span>
              {activeSubject && (
                <>
                  <span className="text-[var(--border)]" aria-hidden="true">
                    /
                  </span>
                  <span className="truncate font-semibold text-[var(--text)]">
                    {activeSubject.name}
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Contadores limpios + tema */}
          <div className="flex shrink-0 items-center gap-3 sm:gap-4">
            <div className="hidden items-center gap-2.5 text-xs text-[var(--text-muted)] sm:flex">
              <span className="tabular-nums whitespace-nowrap">
                <strong className="font-mono font-semibold text-[var(--text)]">
                  {questionCount}
                  {activeSubject?.hasProceduralBank ? "+∞" : ""}
                </strong>{" "}
                preg.
              </span>
              <span className="text-[var(--border)]" aria-hidden="true">
                ·
              </span>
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
              className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-xs font-semibold text-[var(--text)] transition-colors hover:border-[var(--primary)]/60 whitespace-nowrap"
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

      {/* Contenido principal a ancho completo */}
      <main className="mx-auto w-full max-w-6xl flex-1 px-3 pt-4 pb-10 sm:px-6 sm:pt-6">
        {children}
      </main>
    </div>
  );
}
