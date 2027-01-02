import React, { useEffect, useRef, useState } from "react";
import type { User } from "firebase/auth";
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Download,
  LogOut,
  MessageSquareWarning,
  Moon,
  RefreshCw,
  Save,
  Send,
  Sun,
  Trash2,
  Upload,
} from "lucide-react";
import {
  clearAdminErrorsApi,
  fetchAdminCapacityApi,
  reportClientErrorApi,
  type AdminCapacityReport,
} from "../lib/aiClient";
import { LanguageToggle, useLanguage } from "../i18n";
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
  const { lang, tr } = useLanguage();
  const dateLocale = lang === "en" ? "en-US" : "es-ES";
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [examCount, setExamCount] = useState(activeSubject?.examCount ?? 10);
  const [examTimeMin, setExamTimeMin] = useState(activeSubject?.examTimeMin ?? 15);
  const [passScore, setPassScore] = useState(activeSubject?.passScore ?? 5);
  const [defaultOptsCount, setDefaultOptsCount] = useState(
    activeSubject?.defaultOptsCount ?? 4
  );
  const [officialPct, setOfficialPct] = useState(activeSubject?.officialPct ?? 50);
  const [saving, setSaving] = useState(false);
  const [capacity, setCapacity] = useState<AdminCapacityReport | null>(null);
  const [loadingCapacity, setLoadingCapacity] = useState(false);
  const [clearingLogs, setClearingLogs] = useState(false);

  const [reportArea, setReportArea] = useState("Subida de PDF / IA");
  const [reportText, setReportText] = useState("");
  const [sendingReport, setSendingReport] = useState(false);
  const [reportFeedback, setReportFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  const loadCapacity = async (signal?: AbortSignal) => {
    if (
      !user.emailVerified ||
      user.email?.toLowerCase() !== "javierlaszar@gmail.com"
    ) {
      return;
    }
    setLoadingCapacity(true);
    try {
      const report = await fetchAdminCapacityApi(signal);
      if (report) setCapacity(report);
    } catch {
      // Silenciar si se cancela o no está disponible
    } finally {
      setLoadingCapacity(false);
    }
  };

  const handleClearLogs = async () => {
    setClearingLogs(true);
    try {
      const updated = await clearAdminErrorsApi();
      if (updated) setCapacity(updated);
    } finally {
      setClearingLogs(false);
    }
  };

  const handleSendReport = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = reportText.trim();
    if (clean.length < 5) {
      setReportFeedback({
        ok: false,
        text: tr(
          "Describe brevemente qué ha ocurrido (al menos 5 caracteres).",
          "Briefly describe what happened (at least 5 characters)."
        ),
      });
      return;
    }
    setSendingReport(true);
    setReportFeedback(null);
    try {
      const ok = await reportClientErrorApi({
        source: "user_report",
        area: reportArea,
        code: "USER_REPORT",
        message: clean,
      });
      if (ok) {
        setReportText("");
        setReportFeedback({
          ok: true,
          text: tr(
            "¡Gracias! Hemos guardado tu aviso para revisarlo y arreglarlo.",
            "Thanks! We saved your report so we can review and fix it."
          ),
        });
        void loadCapacity();
      } else {
        setReportFeedback({
          ok: false,
          text: tr(
            "No se pudo enviar ahora mismo. Inténtalo de nuevo en un minuto.",
            "Could not send right now. Please try again in a minute."
          ),
        });
      }
    } finally {
      setSendingReport(false);
    }
  };

  useEffect(() => {
    const ctrl = new AbortController();
    void loadCapacity(ctrl.signal);
    return () => ctrl.abort();
  }, [user.uid, user.emailVerified]);

  useEffect(() => {
    if (!activeSubject) return;
    setExamCount(activeSubject.examCount);
    setExamTimeMin(activeSubject.examTimeMin);
    setPassScore(activeSubject.passScore);
    setDefaultOptsCount(activeSubject.defaultOptsCount);
    setOfficialPct(activeSubject.officialPct);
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
        defaultOptsCount,
        officialPct: Math.max(0, Math.min(100, officialPct)),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold tracking-tight sm:text-2xl">
        {tr("Cuenta y Ajustes", "Account & Settings")}
      </h1>

      {/* Perfil Google */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            {user.photoURL ? (
              <img
                src={user.photoURL}
                alt={user.displayName || tr("Avatar de Google", "Google avatar")}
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
                {user.displayName || tr("Usuario de Google", "Google user")}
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
            <span>{tr("Cerrar sesión", "Sign out")}</span>
          </button>
        </div>

        {/* Idioma de la interfaz */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-4">
          <div>
            <h3 className="text-sm font-semibold">
              {tr("Idioma de la web", "Interface language")}
            </h3>
            <p className="text-xs text-[var(--text-muted)]">
              {tr(
                "Cambia los menús, botones y mensajes de RedUni. Se guarda en este dispositivo.",
                "Changes menus, buttons, and labels across RedUni. Saved on this device."
              )}
            </p>
          </div>
          <LanguageToggle />
        </div>

        {/* Tema claro / oscuro */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-4">
          <div>
            <h3 className="text-sm font-semibold">
              {tr("Apariencia", "Appearance")}
            </h3>
            <p className="text-xs text-[var(--text-muted)]">
              {tr(
                "Sincronizada entre tus dispositivos bajo tu cuenta Google.",
                "Synced across your devices under your Google account."
              )}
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
                <span>{tr("Cambiar a claro", "Switch to light")}</span>
              </>
            ) : (
              <>
                <Moon className="h-4 w-4 text-[var(--primary)]" />
                <span>{tr("Cambiar a oscuro", "Switch to dark")}</span>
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
            {tr("Reglas por defecto", "Default rules")} · {activeSubject.name}
          </h2>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            {tr(
              "Estos valores se cargan automáticamente al abrir Estudio y Examen.",
              "These values load automatically when you open Study & Exam."
            )}
          </p>

          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                {tr("Preguntas examen", "Exam questions")}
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
                {tr("Tiempo (min, 0=sin lím.)", "Time (min, 0=unlimited)")}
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
                {tr("Nota de aprobado", "Passing score")}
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
                {tr("Opciones por defecto", "Default options")}
              </label>
              <select
                value={defaultOptsCount}
                onChange={(e) => setDefaultOptsCount(Number(e.target.value))}
                className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-sm"
              >
                <option value={3}>{tr("3 opciones", "3 options")}</option>
                <option value={4}>{tr("4 opciones", "4 options")}</option>
                <option value={5}>{tr("5 opciones", "5 options")}</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                {tr("% Oficiales (mezcla)", "% Official (mix)")}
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
          </div>

          <div className="mt-4 flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[var(--primary)] px-4 text-xs font-bold text-white hover:bg-[var(--primary-hover)] disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              <span>
                {saving
                  ? tr("Guardando…", "Saving…")
                  : tr("Guardar reglas", "Save rules")}
              </span>
            </button>
          </div>
        </form>
      )}

      {/* Copias de seguridad JSON */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <h2 className="text-base font-bold">
          {tr("Copia de seguridad JSON", "JSON Backup")}
        </h2>
        <p className="mt-0.5 text-xs text-[var(--text-muted)]">
          {tr(
            "Exporta todas tus asignaturas, bloques, temas, preguntas, metadatos de archivos e historial. Al importar un archivo JSON podrás elegir entre fusionar o reemplazar los datos existentes. Ten en cuenta que los recortes de imágenes de PDF guardados localmente en este dispositivo no se incluyen en el archivo JSON.",
            "Export all your subjects, units, topics, questions, file metadata, and exam history. When importing a JSON file you can choose to merge or replace existing data. Note that PDF image crops saved locally on this device are not included in the JSON file."
          )}
        </p>

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void onExportJson()}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[var(--primary)] px-4 text-xs font-bold text-white hover:bg-[var(--primary-hover)] whitespace-nowrap"
          >
            <Download className="h-4 w-4" />
            <span>{tr("Exportar copia (.json)", "Export backup (.json)")}</span>
          </button>

          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-xs font-semibold hover:border-[var(--primary)] whitespace-nowrap"
          >
            <Upload className="h-4 w-4" />
            <span>{tr("Importar copia (.json)", "Import backup (.json)")}</span>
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

      {/* Formulario para que cualquier usuario pueda avisar de un fallo */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex items-center gap-2">
          <MessageSquareWarning className="h-4 w-4 text-[var(--accent-amber)]" />
          <h2 className="text-base font-bold">
            {tr("Informar de un problema", "Report an issue")}
          </h2>
        </div>
        <p className="mt-0.5 text-xs text-[var(--text-muted)]">
          {tr(
            "Si algo falla o ves un error extraño al estudiar, cuéntalo aquí brevemente para que pueda revisarlo y arreglarlo. No incluyas contraseñas ni datos personales.",
            "If something breaks or looks wrong while studying, let me know briefly so I can review and fix it. Do not include passwords or personal data."
          )}
        </p>

        <form onSubmit={(e) => void handleSendReport(e)} className="mt-4 space-y-3">
          <div className="grid gap-3 sm:grid-cols-[200px_1fr]">
            <label className="block text-xs font-semibold text-[var(--text-muted)]">
              {tr("Apartado", "Section")}
              <select
                value={reportArea}
                onChange={(e) => setReportArea(e.target.value)}
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-sm text-[var(--text)] focus:border-[var(--primary)] focus:outline-none"
              >
                <option value="Subida de PDF / IA">
                  {tr("Subida de PDF / IA", "PDF upload / AI")}
                </option>
                <option value="Test / Modo Estudio">
                  {tr("Test / Modo Estudio", "Quiz / Study mode")}
                </option>
                <option value="Asignaturas y bloques">
                  {tr("Asignaturas y bloques", "Subjects & units")}
                </option>
                <option value="Cuenta y copias">
                  {tr("Cuenta y copias", "Account & backups")}
                </option>
                <option value="Otro">{tr("Otro", "Other")}</option>
              </select>
            </label>

            <label className="block text-xs font-semibold text-[var(--text-muted)]">
              {tr("¿Qué ha fallado?", "What went wrong?")}
              <input
                type="text"
                maxLength={240}
                value={reportText}
                onChange={(e) => setReportText(e.target.value)}
                placeholder={tr(
                  "Ej.: al pulsar analizar este PDF de 40 páginas se quedó cargando…",
                  "E.g.: analyzing this 40-page PDF got stuck loading…"
                )}
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-sm text-[var(--text)] focus:border-[var(--primary)] focus:outline-none"
              />
            </label>
          </div>

          {reportFeedback && (
            <p
              role={reportFeedback.ok ? "status" : "alert"}
              className={`text-xs font-semibold ${
                reportFeedback.ok
                  ? "text-[var(--accent-ok)]"
                  : "text-[var(--accent-bad)]"
              }`}
            >
              {reportFeedback.text}
            </p>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={sendingReport || !reportText.trim()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--primary)] px-4 text-xs font-bold text-white hover:bg-[var(--primary-hover)] disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              <span>
                {sendingReport
                  ? tr("Enviando…", "Sending…")
                  : tr("Enviar aviso", "Send report")}
              </span>
            </button>
          </div>
        </form>
      </section>

      {/* Monitor privado del propietario: cuándo activar pago por uso y registro de errores */}
      {capacity && (
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-[var(--accent-cyan)]" />
              <h2 className="text-base font-bold">
                {tr(
                  "Estado de capacidad, errores y plan de pago",
                  "Capacity, errors, and billing status"
                )}
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(capacity.recentErrors.length > 0 ||
                capacity.recentAlerts.length > 0) && (
                <button
                  type="button"
                  disabled={clearingLogs}
                  onClick={() => void handleClearLogs()}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-3 text-xs font-semibold text-[var(--text-muted)] hover:border-[var(--accent-bad)] hover:text-[var(--accent-bad)] disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>
                    {clearingLogs
                      ? tr("Limpiando…", "Clearing…")
                      : tr("Limpiar registro", "Clear logs")}
                  </span>
                </button>
              )}
              <button
                type="button"
                disabled={loadingCapacity}
                onClick={() => void loadCapacity()}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-3 text-xs font-semibold hover:border-[var(--primary)] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loadingCapacity ? "animate-spin" : ""}`}
                />
                <span>{tr("Actualizar", "Refresh")}</span>
              </button>
            </div>
          </div>

          <div
            className={`mt-3 flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-xs ${
              capacity.status === "upgrade"
                ? "border-[var(--accent-bad)] bg-[var(--accent-bad)]/10 text-[var(--accent-bad)]"
                : capacity.status === "watch"
                  ? "border-[var(--accent-amber)]/60 bg-[var(--accent-amber)]/10 text-[var(--accent-amber)]"
                  : "border-[var(--accent-ok)]/50 bg-[var(--accent-ok)]/10 text-[var(--accent-ok)]"
            }`}
          >
            {capacity.status === "ok" ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            )}
            <div className="space-y-1">
              <p className="font-bold">
                {capacity.status === "upgrade"
                  ? tr(
                      "Recomendable activar el pago por uso de la API",
                      "Consider enabling pay-as-you-go API billing"
                    )
                  : capacity.status === "watch"
                    ? tr(
                        "Conviene vigilar el uso en horas punta",
                        "Keep an eye on peak-hour usage"
                      )
                    : tr(
                        "El plan gratuito es suficiente por ahora",
                        "The free tier is sufficient for now"
                      )}
              </p>
              <ul className="list-disc space-y-0.5 pl-4 text-[var(--text)]/90">
                {capacity.reasons.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3">
              <p className="text-[11px] text-[var(--text-muted)]">
                {tr("Usuarios hoy", "Users today")}
              </p>
              <p className="mt-1 font-mono text-lg font-bold tabular-nums">
                {capacity.uniqueUsersToday}
              </p>
              <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
                {capacity.uniqueUsersLastHour} {tr("última hora", "last hour")}
              </p>
            </div>
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3">
              <p className="text-[11px] text-[var(--text-muted)]">
                {tr("Peticiones IA hoy", "AI requests today")}
              </p>
              <p className="mt-1 font-mono text-lg font-bold tabular-nums">
                {capacity.requestsToday}
              </p>
              <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
                {capacity.requestsLastHour} {tr("última hora", "last hour")}
              </p>
            </div>
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3">
              <p className="text-[11px] text-[var(--text-muted)]">
                {tr("Cuota / límites", "Quota / limits")}
              </p>
              <p className="mt-1 font-mono text-lg font-bold tabular-nums">
                {capacity.geminiQuotaErrorsToday} / {capacity.rateLimitBlocksToday}
              </p>
              <p className="text-[11px] text-[var(--text-muted)]">
                {tr("API / bloqueos hoy", "API / blocks today")}
              </p>
            </div>
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3">
              <p className="text-[11px] text-[var(--text-muted)]">
                {tr("Errores / informes", "Errors / reports")}
              </p>
              <p className="mt-1 font-mono text-lg font-bold tabular-nums">
                {capacity.errorsToday} / {capacity.userReportsToday}
              </p>
              <p className="text-[11px] text-[var(--text-muted)]">
                {tr("fallos / avisos hoy", "errors / reports today")}
              </p>
            </div>
          </div>

          {capacity.recentErrors.length > 0 && (
            <div className="mt-4 space-y-1.5">
              <p className="text-xs font-semibold text-[var(--text-muted)]">
                {tr("Errores e informes recientes", "Recent errors & reports")} (
                {capacity.recentErrors.length})
              </p>
              <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
                {capacity.recentErrors.map((e, idx) => (
                  <div
                    key={`${e.ts}-${idx}`}
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-3 py-2.5 text-[11px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            e.source === "user_report"
                              ? "bg-[var(--accent-amber)]/20 text-[var(--accent-amber)]"
                              : e.source === "server"
                                ? "bg-[var(--accent-bad)]/15 text-[var(--accent-bad)]"
                                : "bg-[var(--accent-violet)]/15 text-[var(--accent-violet)]"
                          }`}
                        >
                          {e.source === "user_report"
                            ? tr("Usuario", "User")
                            : e.source === "server"
                              ? tr("Servidor IA", "AI Server")
                              : tr("App", "App")}
                        </span>
                        {e.diagnosis && (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              e.diagnosis.severity === "alta"
                                ? "bg-[var(--accent-bad)]/15 text-[var(--accent-bad)]"
                                : e.diagnosis.severity === "media"
                                  ? "bg-[var(--accent-amber)]/20 text-[var(--accent-amber)]"
                                  : "bg-[var(--accent-cyan)]/15 text-[var(--accent-cyan)]"
                            }`}
                          >
                            {e.diagnosis.severity === "alta"
                              ? tr("Prioridad alta", "High priority")
                              : e.diagnosis.severity === "media"
                                ? tr("Media", "Medium")
                                : tr("Baja", "Low")}
                          </span>
                        )}
                        <span className="font-semibold text-[var(--text)]">
                          {e.area}
                        </span>
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                          {e.code}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-[var(--text-muted)] tabular-nums">
                        {new Date(e.ts).toLocaleTimeString(dateLocale, {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                    <p className="mt-1.5 break-words text-[var(--text)]">
                      {e.message}
                    </p>
                    {e.diagnosis && (
                      <details open={idx < 2} className="mt-2 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2">
                        <summary className="cursor-pointer select-none font-semibold text-[var(--accent-cyan)]">
                          {tr("Diagnóstico", "Diagnosis")} ({e.diagnosis.category}){" "}
                          {tr("y cómo resolverlo", "and how to resolve it")}
                        </summary>
                        <div className="mt-1.5 space-y-1.5 text-[var(--text)]/90">
                          <p>
                            <span className="font-semibold text-[var(--text)]">
                              {tr("Causa probable: ", "Likely cause: ")}
                            </span>
                            {e.diagnosis.summary}
                          </p>
                          <div>
                            <p className="font-semibold text-[var(--text)]">
                              {tr("Pasos sugeridos:", "Suggested steps:")}
                            </p>
                            <ol className="mt-0.5 list-decimal space-y-0.5 pl-4">
                              {e.diagnosis.steps.map((step, sIdx) => (
                                <li key={sIdx}>{step}</li>
                              ))}
                            </ol>
                          </div>
                        </div>
                      </details>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {capacity.recentAlerts.length > 0 && (
            <div className="mt-4 space-y-1.5">
              <p className="text-xs font-semibold text-[var(--text-muted)]">
                {tr("Alertas de capacidad", "Capacity alerts")} (
                {capacity.recentAlerts.length})
              </p>
              <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
                {capacity.recentAlerts.map((a, idx) => (
                  <div
                    key={`${a.ts}-${idx}`}
                    className="flex items-start justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 text-[11px]"
                  >
                    <span>{a.message}</span>
                    <span className="shrink-0 font-mono text-[var(--text-muted)] tabular-nums">
                      {new Date(a.ts).toLocaleTimeString(dateLocale, {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <p className="mt-3 text-[11px] text-[var(--text-muted)]">
            {tr(
              "Solo visible para tu cuenta de propietario. Guarda registros anónimos en memoria desde el último reinicio del servidor (",
              "Only visible to your owner account. Keeps anonymous in-memory logs since the last server restart ("
            )}
            {new Date(capacity.startedAt).toLocaleString(dateLocale, {
              day: "2-digit",
              month: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
            })}
            {tr(
              "), sin almacenar correos, contraseñas ni contenido de apuntes.",
              "), without storing emails, passwords, or note contents."
            )}
          </p>
        </section>
      )}
    </div>
  );
}
