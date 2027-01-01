import React, { useEffect, useRef, useState } from "react";
import type { User } from "firebase/auth";
import { Download, LogOut, Moon, Save, Sun, Upload } from "lucide-react";
import type { Subject, SubjectDoc, ThemeMode } from "../types";

interface AccountSettingsViewProps {
  user: User;
  themeMode: ThemeMode;
  activeSubject: Subject | null;
  onToggleTheme: () => void;
  onSignOut: () => void;
  onSaveSubjectDefaults: (
    subjectId: string,
    patch: Partial<SubjectDoc>
  ) => Promise<void>;
  onExportJson: () => Promise<void>;
  onImportJson: (file: File) => Promise<void>;
}

export function AccountSettingsView({
  user,
  themeMode,
  activeSubject,
  onToggleTheme,
  onSignOut,
  onSaveSubjectDefaults,
  onExportJson,
  onImportJson,
}: AccountSettingsViewProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [examCount, setExamCount] = useState(activeSubject?.examCount ?? 10);
  const [examTimeMin, setExamTimeMin] = useState(activeSubject?.examTimeMin ?? 15);
  const [passScore, setPassScore] = useState(activeSubject?.passScore ?? 5);
  const [penalty, setPenalty] = useState(
    activeSubject ? Number(activeSubject.penalty.toFixed(4)) : 0.3333
  );
  const [defaultOptsCount, setDefaultOptsCount] = useState(
    activeSubject?.defaultOptsCount ?? 4
  );
  const [officialPct, setOfficialPct] = useState(activeSubject?.officialPct ?? 50);
  const [studyLen, setStudyLen] = useState(activeSubject?.studyLen ?? 10);
  const [studyPenalty, setStudyPenalty] = useState(
    activeSubject ? Number(activeSubject.studyPenalty.toFixed(4)) : 0
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!activeSubject) return;
    setExamCount(activeSubject.examCount);
    setExamTimeMin(activeSubject.examTimeMin);
    setPassScore(activeSubject.passScore);
    setPenalty(Number(activeSubject.penalty.toFixed(4)));
    setDefaultOptsCount(activeSubject.defaultOptsCount);
    setOfficialPct(activeSubject.officialPct);
    setStudyLen(activeSubject.studyLen);
    setStudyPenalty(Number(activeSubject.studyPenalty.toFixed(4)));
  }, [activeSubject]);

  const handleSaveDefaults = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSubject) return;
    setSaving(true);
    try {
      await onSaveSubjectDefaults(activeSubject.id, {
        examCount: Math.max(1, examCount),
        examTimeMin: Math.max(0, examTimeMin),
        passScore: Math.max(0, Math.min(10, passScore)),
        penalty: Math.max(0, penalty),
        defaultOptsCount,
        officialPct: Math.max(0, Math.min(100, officialPct)),
        studyLen: Math.max(0, studyLen),
        studyPenalty: Math.max(0, studyPenalty),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold tracking-tight sm:text-2xl">
        Cuenta y Ajustes
      </h1>

      {/* Perfil Google */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            {user.photoURL ? (
              <img
                src={user.photoURL}
                alt={user.displayName || "Avatar de Google"}
                referrerPolicy="no-referrer"
                className="h-12 w-12 rounded-full border border-[var(--border)] object-cover"
              />
            ) : (
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--primary)] text-base font-bold text-white">
                {(user.displayName || user.email || "U").charAt(0).toUpperCase()}
              </div>
            )}
            <div>
              <h2 className="text-base font-bold">
                {user.displayName || "Usuario de Google"}
              </h2>
              <p className="text-xs text-[var(--text-muted)]">{user.email}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onSignOut}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-xs font-semibold text-[var(--accent-bad)] transition-colors hover:border-[var(--accent-bad)] whitespace-nowrap"
          >
            <LogOut className="h-4 w-4" />
            <span>Cerrar sesión</span>
          </button>
        </div>

        {/* Tema claro / oscuro */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-4">
          <div>
            <h3 className="text-sm font-semibold">Apariencia</h3>
            <p className="text-xs text-[var(--text-muted)]">
              Sincronizada entre tus dispositivos bajo tu cuenta Google.
            </p>
          </div>
          <button
            type="button"
            onClick={onToggleTheme}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-xs font-semibold hover:border-[var(--primary)] whitespace-nowrap"
          >
            {themeMode === "dark" ? (
              <>
                <Sun className="h-4 w-4 text-[var(--accent-amber)]" />
                <span>Cambiar a claro</span>
              </>
            ) : (
              <>
                <Moon className="h-4 w-4 text-[var(--primary)]" />
                <span>Cambiar a oscuro</span>
              </>
            )}
          </button>
        </div>
      </section>

      {/* Reglas por defecto */}
      {activeSubject && (
        <form
          onSubmit={(e) => void handleSaveDefaults(e)}
          className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5"
        >
          <h2 className="text-base font-bold">
            Reglas por defecto · {activeSubject.name}
          </h2>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            Estos valores se cargan automáticamente al abrir Estudio y Examen.
          </p>

          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                Preguntas examen
              </label>
              <input
                type="number"
                min={1}
                max={100}
                value={examCount}
                onChange={(e) => setExamCount(Number(e.target.value) || 1)}
                className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 font-mono text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                Tiempo (min, 0=sin lím.)
              </label>
              <input
                type="number"
                min={0}
                max={240}
                value={examTimeMin}
                onChange={(e) => setExamTimeMin(Number(e.target.value) || 0)}
                className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 font-mono text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                Nota de aprobado
              </label>
              <input
                type="number"
                min={0}
                max={10}
                step={0.1}
                value={passScore}
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw === "") {
                    setPassScore(0);
                    return;
                  }
                  const n = Number(raw);
                  if (Number.isFinite(n)) setPassScore(Math.max(0, Math.min(10, n)));
                }}
                className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 font-mono text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                Penalización examen
              </label>
              <input
                type="number"
                min={0}
                max={5}
                step={0.01}
                value={penalty}
                onChange={(e) => setPenalty(Number(e.target.value) || 0)}
                className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 font-mono text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                Opciones por defecto
              </label>
              <select
                value={defaultOptsCount}
                onChange={(e) => setDefaultOptsCount(Number(e.target.value))}
                className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-sm"
              >
                <option value={3}>3 opciones</option>
                <option value={4}>4 opciones</option>
                <option value={5}>5 opciones</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                % Oficiales (mezcla)
              </label>
              <input
                type="number"
                min={0}
                max={100}
                step={5}
                value={officialPct}
                onChange={(e) => setOfficialPct(Number(e.target.value) || 0)}
                className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 font-mono text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                Longitud estudio (0=∞)
              </label>
              <input
                type="number"
                min={0}
                max={100}
                value={studyLen}
                onChange={(e) => setStudyLen(Number(e.target.value) || 0)}
                className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 font-mono text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                Penalización estudio
              </label>
              <input
                type="number"
                min={0}
                max={5}
                step={0.01}
                value={studyPenalty}
                onChange={(e) => setStudyPenalty(Number(e.target.value) || 0)}
                className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 font-mono text-sm tabular-nums"
              />
            </div>
          </div>

          <div className="mt-4 flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[var(--primary)] px-4 text-xs font-bold text-white hover:bg-[var(--primary-hover)] disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              <span>{saving ? "Guardando…" : "Guardar reglas"}</span>
            </button>
          </div>
        </form>
      )}

      {/* Copias de seguridad JSON */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <h2 className="text-base font-bold">Copia de seguridad JSON</h2>
        <p className="mt-0.5 text-xs text-[var(--text-muted)]">
          Exporta todas tus asignaturas, bloques, temas, preguntas, metadatos de archivos e historial. Al importar un archivo JSON podrás elegir entre fusionar o reemplazar los datos existentes. Ten en cuenta que los recortes de imágenes de PDF guardados localmente en este dispositivo no se incluyen en el archivo JSON.
        </p>

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void onExportJson()}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[var(--primary)] px-4 text-xs font-bold text-white hover:bg-[var(--primary-hover)] whitespace-nowrap"
          >
            <Download className="h-4 w-4" />
            <span>Exportar copia (.json)</span>
          </button>

          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-xs font-semibold hover:border-[var(--primary)] whitespace-nowrap"
          >
            <Upload className="h-4 w-4" />
            <span>Importar copia (.json)</span>
          </button>

          <input
            ref={fileRef}
            type="file"
            accept=".json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onImportJson(f);
              e.target.value = "";
            }}
          />
        </div>
      </section>
    </div>
  );
}
