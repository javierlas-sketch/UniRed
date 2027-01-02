import { Loader2, AlertCircle } from "lucide-react";
import { UniRedLogo, UniRedWordmark } from "./UniRedLogo";
import { LanguageToggle, useLanguage } from "../i18n";

interface LoginScreenProps {
  loading: boolean;
  error: string | null;
  onSignIn: () => void;
}

export function LoginScreen({ loading, error, onSignIn }: LoginScreenProps) {
  const { tr } = useLanguage();
  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center bg-[var(--bg)] px-6 py-12 text-[var(--text)]">
      <div className="absolute top-4 right-4 pt-safe sm:top-6 sm:right-6">
        <LanguageToggle compact />
      </div>

      <div className="flex w-full max-w-sm flex-col items-center gap-7 text-center">
        <div className="flex flex-col items-center gap-3.5">
          <UniRedLogo size={54} />
          <h1 className="text-4xl leading-none">
            <UniRedWordmark />
          </h1>
          <p className="mt-1 max-w-[34ch] text-sm leading-relaxed text-[var(--text-muted)]">
            {tr(
              "Convierte tus apuntes y exámenes en PDF en test interactivos con IA. Organiza tus asignaturas, entrena en modo estudio o examen real y sigue tu evolución en tiempo real.",
              "Turn your PDF notes and past exams into interactive AI quizzes. Organize your subjects, train in study or real exam mode, and track your progress in real time."
            )}
          </p>
        </div>

        <button
          type="button"
          onClick={onSignIn}
          disabled={loading}
          className="inline-flex min-h-[48px] w-full max-w-xs items-center justify-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-5 py-3 text-sm font-semibold text-[var(--text)] transition-colors hover:border-[var(--primary)] hover:bg-[var(--surface2)] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {loading ? (
            <Loader2 className="h-5 w-5 animate-spin text-[var(--primary)]" />
          ) : (
            <svg className="h-5 w-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
              />
              <path
                fill="#FBBC05"
                d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
              />
              <path
                fill="#EA4335"
                d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
              />
            </svg>
          )}
          <span className="whitespace-nowrap">
            {loading
              ? tr("Conectando…", "Connecting…")
              : tr("Continuar con Google", "Continue with Google")}
          </span>
        </button>

        {error && (
          <div
            role="alert"
            className="flex w-full items-start gap-2 rounded-xl border border-[var(--accent-bad)] bg-[var(--accent-bad)]/10 px-3.5 py-2.5 text-left text-xs text-[var(--accent-bad)]"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>
    </div>
  );
}
