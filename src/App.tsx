import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from "firebase/auth";
import { AlertCircle, CheckCircle2, Info, Loader2, RotateCcw, WifiOff, X } from "lucide-react";
import {
  auth,
  formatReadableFirestoreError,
  googleProvider,
} from "./firebase";
import {
  batchUpdateQuestions,
  clearExamHistory,
  createBlock,
  createExamHistory,
  createQuestion,
  createQuestionsBatch,
  createSourceFileWithChunks,
  createSubject,
  createTopic,
  createTreeBatch,
  deleteBlock,
  deleteQuestion,
  deleteSourceFileDeep,
  deleteSubjectDeep,
  deleteTopic,
  fetchFileChunks,
  fetchSubjectBundle,
  fetchSubjects,
  loadAndBootstrapUser,
  markChunksUsed,
  resetFileChunksCoverage,
  updateBlock,
  updateQuestion,
  updateSourceFile,
  updateSubject,
  updateTopic,
  updateUserActiveSubject,
  updateUserTheme,
} from "./lib/firestoreRepo";
import { clearAllChunkCaches } from "./lib/chunkCache";
import {
  clearStructureAnalysisCache,
  fetchAdminCapacityApi,
  reportClientErrorApi,
} from "./lib/aiClient";
import {
  clearFigureUrlCache,
  deleteFigureById,
  deleteFiguresByFile,
  deleteFiguresBySubject,
  listFiguresBySubject,
  updateFigureMeta,
} from "./lib/figureStore";
import type { VisualFigureMeta } from "./lib/visualTypes";
import {
  buildSessionBatch,
  getProceduralByFamily,
  isQuestionUnclassified,
  normText,
  scoreQuestion,
  shuffleQuestionForSession,
} from "./lib/quizEngine";
import { useLanguage } from "./i18n";
import { LoginScreen } from "./components/LoginScreen";
import { AppShell } from "./components/AppShell";
import {
  ConfirmDialog,
  type DialogConfig,
  type DialogResult,
} from "./components/ConfirmDialog";
import {
  QuizConfigView,
  type LaunchRequest,
} from "./components/QuizConfigView";
import { ActiveSessionView } from "./components/ActiveSessionView";
import { ResultsView } from "./components/ResultsView";
import { SubjectsStructureTab } from "./components/SubjectsStructureTab";
import { SubjectsFilesTab } from "./components/SubjectsFilesTab";
import { SubjectsBankTab } from "./components/SubjectsBankTab";
import { SubjectsCoverageTab } from "./components/SubjectsCoverageTab";
import { AccountSettingsView } from "./components/AccountSettingsView";
import type {
  Block,
  BlockDoc,
  ExamHistoryDoc,
  MainTab,
  Question,
  QuestionDoc,
  QuizSession,
  SessionRecord,
  SessionSummary,
  SourceChunk,
  SourceChunkDoc,
  SourceFile,
  SourceFileDoc,
  Subject,
  SubjectBundle,
  SubjectDoc,
  SubjectsSubtab,
  ThemeMode,
  Topic,
  TopicDoc,
} from "./types";

interface ToastItem {
  id: number;
  message: string;
  tone: "info" | "warn" | "bad" | "ok";
}

interface ExportBundlePayload {
  subject: SubjectDoc & { id?: string };
  blocks: Array<BlockDoc & { id?: string }>;
  topics: Array<TopicDoc & { id?: string }>;
  questions: Array<QuestionDoc & { id?: string }>;
  sourceFiles: Array<
    SourceFileDoc & {
      id?: string;
      chunks?: Array<SourceChunkDoc & { id?: string }>;
    }
  >;
  examHistory: Array<ExamHistoryDoc & { id?: string }>;
}

interface ExportPayload {
  app: "RedUni" | "UniRed";
  version: number;
  exportedAt: string;
  activeSubjectId?: string;
  bundles: ExportBundlePayload[];
}

function applyThemeDom(mode: ThemeMode) {
  const root = document.documentElement;
  root.classList.toggle("dark", mode === "dark");
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", mode === "dark" ? "#0D121C" : "#F6F7FA");
  }
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

export default function App() {
  const { lang, tr } = useLanguage();
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [themeMode, setThemeMode] = useState<ThemeMode>("dark");
  const [dataLoading, setDataLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [activeSubjectId, setActiveSubjectId] = useState<string>("");
  const [bundle, setBundle] = useState<SubjectBundle | null>(null);
  const [figures, setFigures] = useState<VisualFigureMeta[]>([]);

  const [activeTab, setActiveTab] = useState<MainTab>("quiz");
  const [subjectsSubtab, setSubjectsSubtab] =
    useState<SubjectsSubtab>("structure");

  const [session, setSession] = useState<QuizSession | null>(null);
  const [summary, setSummary] = useState<SessionSummary | null>(null);

  const [toast, setToast] = useState<ToastItem | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== "undefined" ? navigator.onLine : true
  );
  const bundleCacheRef = useRef<Map<string, SubjectBundle>>(new Map());
  const pendingStatsRef = useRef<(() => Promise<void>) | null>(null);
  const [statsSaveError, setStatsSaveError] = useState<string | null>(null);

  const [dialogConfig, setDialogConfig] = useState<DialogConfig | null>(null);
  const dialogResolverRef = useRef<((res: DialogResult) => void) | null>(null);

  const notify = useCallback(
    (message: string, tone: "info" | "warn" | "bad" | "ok" = "info") => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
      setToast({ id: Date.now(), message, tone });
      toastTimerRef.current = window.setTimeout(
        () => setToast(null),
        tone === "bad" ? 7000 : 4200
      );
    },
    []
  );

  const askDialog = useCallback((cfg: DialogConfig): Promise<DialogResult> => {
    return new Promise((resolve) => {
      dialogResolverRef.current = resolve;
      setDialogConfig(cfg);
    });
  }, []);

  const handleDialogResolve = useCallback((res: DialogResult) => {
    const fn = dialogResolverRef.current;
    dialogResolverRef.current = null;
    setDialogConfig(null);
    if (fn) fn(res);
  }, []);

  useEffect(() => {
    applyThemeDom(themeMode);
  }, [themeMode]);

  // Mantener caché en memoria sincronizada con el bundle activo
  useEffect(() => {
    if (bundle) {
      bundleCacheRef.current.set(bundle.subject.id, bundle);
    }
  }, [bundle]);

  // Limpiar temporizador de avisos al desmontar
  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Detección de estado de conexión (online / offline)
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      notify(tr("Conexión recuperada.", "Connection restored."), "ok");
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [notify, tr]);

  const loadSubjectData = useCallback(
    async (uid: string, subj: Subject, forceRefresh = false) => {
      if (!forceRefresh) {
        const cached = bundleCacheRef.current.get(subj.id);
        if (cached) {
          setLoadError(null);
          setBundle({ ...cached, subject: subj });
          return;
        }
      }
      setDataLoading(true);
      setLoadError(null);
      try {
        const fetched = await fetchSubjectBundle(uid, subj);
        bundleCacheRef.current.set(subj.id, fetched);
        setBundle(fetched);
      } catch (err) {
        const msg = formatReadableFirestoreError(err);
        setLoadError(msg);
        notify(msg, "bad");
      } finally {
        setDataLoading(false);
      }
    },
    [notify]
  );

  const refreshFigures = useCallback(async () => {
    if (!user || !bundle?.subject.id) {
      setFigures([]);
      return;
    }
    const list = await listFiguresBySubject(user.uid, bundle.subject.id);
    setFigures(list);
  }, [user, bundle?.subject.id]);

  useEffect(() => {
    if (!user || !bundle?.subject.id) {
      setFigures([]);
      return;
    }
    let alive = true;
    void listFiguresBySubject(user.uid, bundle.subject.id).then((list) => {
      if (alive) setFigures(list);
    });
    return () => {
      alive = false;
    };
  }, [user, bundle?.subject.id]);

  // Captura silenciosa de errores inesperados de la app para el registro del propietario
  useEffect(() => {
    if (!user) return;
    const onWindowError = (event: ErrorEvent) => {
      const msg = String(event.message || "").trim();
      if (!msg || /ResizeObserver loop/i.test(msg)) return;
      void reportClientErrorApi({
        source: "client",
        area: "App",
        code: event.error?.name || "JS_ERROR",
        message: msg,
      });
    };
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      const msg =
        reason instanceof Error
          ? reason.message
          : typeof reason === "string"
            ? reason
            : "";
      if (!msg || /AbortError|cancelad/i.test(msg)) return;
      void reportClientErrorApi({
        source: "client",
        area: "App",
        code: reason instanceof Error ? reason.name : "PROMISE_REJECTION",
        message: msg,
      });
    };
    window.addEventListener("error", onWindowError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    return () => {
      window.removeEventListener("error", onWindowError);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
    };
  }, [user]);

  // Suscripción al estado de autenticación de Google
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      setAuthError(null);

      if (!currentUser) {
        bundleCacheRef.current.clear();
        clearAllChunkCaches();
        clearStructureAnalysisCache();
        clearFigureUrlCache();
        pendingStatsRef.current = null;
        setStatsSaveError(null);
        setSubjects([]);
        setActiveSubjectId("");
        setBundle(null);
        setFigures([]);
        setSession(null);
        setSummary(null);
        setLoadError(null);
        setAuthReady(true);
        return;
      }

      setDataLoading(true);
      setLoadError(null);
      try {
        const profile = await loadAndBootstrapUser(currentUser);
        setThemeMode(profile.themeMode);
        applyThemeDom(profile.themeMode);

        const list = await fetchSubjects(currentUser.uid);
        setSubjects(list);

        if (list.length > 0) {
          const preferred =
            list.find((s) => s.id === profile.activeSubjectId) || list[0];
          setActiveSubjectId(preferred.id);
          const fetchedBundle = await fetchSubjectBundle(
            currentUser.uid,
            preferred
          );
          setBundle(fetchedBundle);
        } else {
          setActiveSubjectId("");
          setBundle(null);
        }

        if (
          currentUser.emailVerified &&
          currentUser.email?.toLowerCase() === "javierlaszar@gmail.com"
        ) {
          void fetchAdminCapacityApi()
            .then((report) => {
              if (!report) return;
              const issues =
                (report.errorsToday || 0) + (report.userReportsToday || 0);
              if (report.status === "upgrade") {
                notify(
                  issues > 0
                    ? tr(
                        `Aviso de propietario: conviene activar pago por uso y hay ${issues} error(es)/informe(s) nuevos en Cuenta y Ajustes.`,
                        `Owner alert: consider enabling pay-as-you-go billing and there are ${issues} new error(s)/report(s) in Account & Settings.`
                      )
                    : tr(
                        "Aviso de capacidad: conviene activar el pago por uso de la API (revisa Cuenta y Ajustes).",
                        "Capacity alert: consider enabling API pay-as-you-go billing (check Account & Settings)."
                      ),
                  "warn"
                );
              } else if (issues > 0) {
                notify(
                  tr(
                    `Hay ${issues} error(es) o informe(s) de usuarios registrados hoy (revisa Cuenta y Ajustes).`,
                    `There are ${issues} error(s) or user report(s) logged today (check Account & Settings).`
                  ),
                  "warn"
                );
              }
            })
            .catch(() => {
              // Silenciar si no está disponible
            });
        }
      } catch (err) {
        const msg = formatReadableFirestoreError(err);
        setLoadError(msg);
        notify(msg, "bad");
      } finally {
        setDataLoading(false);
        setAuthReady(true);
      }
    });

    return () => unsub();
  }, [notify]);

  const handleGoogleSignIn = async () => {
    setAuthLoading(true);
    setAuthError(null);
    const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
    const isInAppWebView = /WhatsApp|Instagram|FBAN|FBAV|TikTok|Line\/|Twitter/i.test(ua);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = (err as { code?: string })?.code || "";
      if (code === "auth/popup-closed-by-user") {
        setAuthError(tr("Inicio de sesión cancelado.", "Sign-in cancelled."));
      } else if (
        code === "auth/popup-blocked" ||
        code === "auth/operation-not-supported-in-this-environment" ||
        (isInAppWebView && code.startsWith("auth/"))
      ) {
        setAuthError(
          isInAppWebView
            ? tr(
                "Estás abriendo RedUni dentro del navegador de otra app. Ábrelo en Safari o Chrome para iniciar sesión con Google.",
                "You're opening RedUni inside another app's browser. Open it in Safari or Chrome to sign in with Google."
              )
            : tr(
                "El navegador bloqueó la ventana de Google. Permite las ventanas emergentes (en iPhone: Ajustes > Safari) e inténtalo de nuevo.",
                "Your browser blocked the Google popup. Allow pop-ups (on iPhone: Settings > Safari) and try again."
              )
        );
      } else if (code === "auth/network-request-failed") {
        setAuthError(
          tr(
            "Error de red al conectar con Google. Comprueba tu conexión a internet.",
            "Network error while connecting to Google. Check your internet connection."
          )
        );
      } else {
        setAuthError(formatReadableFirestoreError(err));
      }
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignOut = async () => {
    try {
      await signOut(auth);
      setActiveTab("quiz");
      setSession(null);
      setSummary(null);
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    }
  };

  const activeSubject = useMemo(
    () => subjects.find((s) => s.id === activeSubjectId) || subjects[0] || null,
    [subjects, activeSubjectId]
  );

  const unclassifiedCount = useMemo(() => {
    if (!bundle) return 0;
    return bundle.questions.filter((q) =>
      isQuestionUnclassified(q, bundle.blocks, bundle.topics)
    ).length;
  }, [bundle]);

  const handleSelectSubject = async (subjectId: string) => {
    if (!user || subjectId === activeSubjectId) return;
    const target = subjects.find((s) => s.id === subjectId);
    if (!target) return;
    setActiveSubjectId(subjectId);
    setSession(null);
    setSummary(null);
    await loadSubjectData(user.uid, target);
    try {
      await updateUserActiveSubject(user.uid, subjectId);
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    }
  };

  const handleToggleTheme = async () => {
    const next: ThemeMode = themeMode === "dark" ? "light" : "dark";
    setThemeMode(next);
    applyThemeDom(next);
    if (user) {
      try {
        await updateUserTheme(user.uid, next);
      } catch (err) {
        notify(formatReadableFirestoreError(err), "bad");
      }
    }
  };

  // =========================================================================
  // Ciclo de vida de sesiones (Estudio y Examen)
  // =========================================================================

  const finishSessionRef = useRef<(s: QuizSession) => Promise<void>>(
    async () => {}
  );

  const finishSession = useCallback(
    async (curr: QuizSession) => {
      if (!user || !bundle) return;

      const records: SessionRecord[] = curr.items.map((q, i) => ({
        question: q,
        selectedIndices: curr.answers[i] || [],
        result: scoreQuestion(
          q,
          curr.answers[i] || [],
          curr.penalty,
          curr.multiCriterion,
          curr.partialFloor
        ),
      }));

      let okCount = 0;
      let partialCount = 0;
      let badCount = 0;
      let blankCount = 0;
      let totalPts = 0;

      const blockStats: SessionSummary["blockStats"] = {};
      const topicStats: SessionSummary["topicStats"] = {};

      for (const rec of records) {
        totalPts += rec.result.score;
        if (rec.result.status === "ok") okCount++;
        else if (rec.result.status === "partial") partialCount++;
        else if (rec.result.status === "bad") badCount++;
        else blankCount++;

        const bKey = rec.question.blockId || "__none__";
        if (!blockStats[bKey]) blockStats[bKey] = { pts: 0, n: 0, ok: 0 };
        blockStats[bKey].pts += rec.result.score;
        blockStats[bKey].n += 1;
        if (rec.result.status === "ok") blockStats[bKey].ok += 1;

        const tKey = `${bKey}::${rec.question.topicId || "unclassified"}`;
        if (!topicStats[tKey]) {
          topicStats[tKey] = {
            blockId: rec.question.blockId || "",
            topicId: rec.question.topicId || "unclassified",
            pts: 0,
            n: 0,
            ok: 0,
          };
        }
        topicStats[tKey].pts += rec.result.score;
        topicStats[tKey].n += 1;
        if (rec.result.status === "ok") topicStats[tKey].ok += 1;
      }

      const totalCount = Math.max(1, records.length);
      const score10 = Math.max(0, Math.min(10, (totalPts / totalCount) * 10));
      const elapsedSec = Math.max(
        1,
        Math.round((Date.now() - curr.startMs) / 1000)
      );
      const timeLabel = formatDuration(elapsedSec);
      const offCount = curr.items.filter((q) => q.origin === "official").length;
      const varCount = curr.items.length - offCount;
      const varietyLabel = `${offCount} of. · ${varCount} var.`;
      const hasMulti = curr.items.some((q) => q.type === "multi");

      const nextSummary: SessionSummary = {
        subjectId: curr.subjectId,
        mode: curr.mode,
        score10,
        totalPts,
        totalCount: records.length,
        okCount,
        partialCount,
        badCount,
        blankCount,
        timeLabel,
        varietyLabel,
        penalty: curr.penalty,
        hasMulti,
        multiCriterion: curr.multiCriterion,
        partialFloor: curr.partialFloor,
        blockStats,
        topicStats,
        records,
      };

      setSession(null);
      setSummary(nextSummary);
      setStatsSaveError(null);
      pendingStatsRef.current = null;

      // Actualizar estadísticas persistentes con soporte de reintento si falla la red
      const persistStats = async () => {
        try {
          const now = Date.now();
          const updates: Array<{ id: string; patch: Partial<QuestionDoc> }> = [];
          const localMap = new Map(bundle.questions.map((q) => [q.id, q]));
          const answeredCount = okCount + partialCount + badCount;

          for (const rec of records) {
            if (rec.question.isProcedural) continue;
            const prev = localMap.get(rec.question.id);
            if (!prev) continue;
            if (rec.result.status === "blank") continue;

            const updated: Question = {
              ...prev,
              seenCount: prev.seenCount + 1,
              correctCount:
                prev.correctCount + (rec.result.status === "ok" ? 1 : 0),
              partialCount:
                prev.partialCount + (rec.result.status === "partial" ? 1 : 0),
              wrongCount:
                prev.wrongCount + (rec.result.status === "bad" ? 1 : 0),
              lastSeenMs: now,
            };
            localMap.set(prev.id, updated);
            updates.push({
              id: prev.id,
              patch: {
                seenCount: updated.seenCount,
                correctCount: updated.correctCount,
                partialCount: updated.partialCount,
                wrongCount: updated.wrongCount,
                lastSeenMs: now,
              },
            });
          }

          if (updates.length > 0) {
            await batchUpdateQuestions(user.uid, bundle.subject.id, updates);
          }

          // Calcular nueva racha
          let nextStreak = bundle.subject.streak;
          for (const rec of records) {
            if (rec.result.status === "ok") nextStreak += 1;
            else if (rec.result.status === "bad") nextStreak = 0;
          }
          const nextBest = Math.max(bundle.subject.bestStreak, nextStreak);
          const nextTotalSolved = bundle.subject.totalSolved + answeredCount;

          await updateSubject(user.uid, bundle.subject.id, {
            streak: nextStreak,
            bestStreak: nextBest,
            totalSolved: nextTotalSolved,
          });

          let savedHistory = bundle.examHistory;
          if (curr.mode === "exam") {
            const multiLabel = !hasMulti
              ? "—"
              : curr.multiCriterion === "partial"
                ? `Parcial (suelo ${
                    curr.partialFloor === "penalty" ? "−pen." : "0"
                  })`
                : "Todo o nada";
            const entry = await createExamHistory(user.uid, bundle.subject.id, {
              dateLabel: new Date().toLocaleDateString(
                lang === "en" ? "en-US" : "es-ES",
                {
                  day: "2-digit",
                  month: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                }
              ),
              score10: Number(score10.toFixed(2)),
              okCount,
              partialCount,
              badCount,
              blankCount,
              totalCount: records.length,
              timeLabel,
              varietyLabel,
              multiCriterion: multiLabel,
            });
            savedHistory = [entry, ...bundle.examHistory];
          }

          const updatedSubject: Subject = {
            ...bundle.subject,
            streak: nextStreak,
            bestStreak: nextBest,
            totalSolved: nextTotalSolved,
          };
          setSubjects((prev) =>
            prev.map((s) => (s.id === updatedSubject.id ? updatedSubject : s))
          );
          setBundle((prev) =>
            prev
              ? {
                  ...prev,
                  subject: updatedSubject,
                  questions: Array.from(localMap.values()),
                  examHistory: savedHistory,
                }
              : prev
          );
          pendingStatsRef.current = null;
          setStatsSaveError(null);
        } catch (err) {
          const readable = formatReadableFirestoreError(err);
          pendingStatsRef.current = persistStats;
          setStatsSaveError(readable);
          notify(
            tr(
              `No se pudieron guardar las estadísticas: ${readable}`,
              `Could not save statistics: ${readable}`
            ),
            "bad"
          );
        }
      };

      await persistStats();
    },
    [user, bundle, notify, lang, tr]
  );

  useEffect(() => {
    finishSessionRef.current = finishSession;
  }, [finishSession]);

  // Cronómetro de examen real
  useEffect(() => {
    if (!session || !session.hasTimer) return;
    const id = window.setInterval(() => {
      setSession((prev) => {
        if (!prev || !prev.hasTimer) return prev;
        if (prev.timeLeftSec <= 1) {
          window.setTimeout(() => {
            notify(
              tr(
                "Tiempo agotado. Corrigiendo el examen…",
                "Time is up. Grading your exam…"
              ),
              "warn"
            );
            void finishSessionRef.current({ ...prev, timeLeftSec: 0 });
          }, 0);
          return { ...prev, timeLeftSec: 0 };
        }
        return { ...prev, timeLeftSec: prev.timeLeftSec - 1 };
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [session?.hasTimer, session?.startMs, notify]);

  const launchSession = async (req: LaunchRequest) => {
    if (!bundle) return;
    const targetCount = req.infinite ? 10 : Math.max(1, req.count);
    const batch = buildSessionBatch({
      questions: bundle.questions,
      hasProceduralBank: bundle.subject.hasProceduralBank,
      scope: req.scope,
      count: targetCount,
      originFilter: req.originFilter,
      officialPct: req.officialPct,
      types: req.types,
      includeMastered: req.includeMastered,
    });

    if (batch.items.length === 0) {
      notify(
        tr(
          "No hay preguntas disponibles con esos filtros. Añade preguntas o amplía el alcance.",
          "No questions match those filters. Add questions or widen the scope."
        ),
        "warn"
      );
      return;
    }

    if (!req.infinite && batch.items.length < req.count) {
      const res = await askDialog({
        title: tr("Menos preguntas disponibles", "Fewer questions available"),
        message: tr(
          `Pediste ${req.count} preguntas, pero con estos filtros solo hay ${batch.items.length} disponibles. ¿Quieres iniciar la sesión con esas ${batch.items.length}?`,
          `You requested ${req.count} questions, but only ${batch.items.length} match these filters. Start the session with those ${batch.items.length}?`
        ),
        confirmLabel: tr(
          `Empezar con ${batch.items.length}`,
          `Start with ${batch.items.length}`
        ),
        cancelLabel: tr("Cancelar", "Cancel"),
      });
      if (res.action !== "confirm") return;
    }

    const hasTimer = req.mode === "exam" && req.timeMin > 0;
    setSummary(null);
    setActiveTab("quiz");
    setSession({
      subjectId: bundle.subject.id,
      mode: req.mode,
      scope: req.scope,
      types: req.types,
      originFilter: req.originFilter,
      officialPct: req.officialPct,
      penalty: req.penalty,
      multiCriterion: req.multiCriterion,
      partialFloor: req.partialFloor,
      includeMastered: req.includeMastered,
      infinite: req.infinite,
      items: batch.items,
      answers: batch.items.map(() => []),
      checked: batch.items.map(() => false),
      flagged: batch.items.map(() => false),
      usedIds: batch.usedIds,
      usedFamilies: batch.usedFamilies,
      usedConcepts: batch.usedConcepts,
      mixNotice: batch.mixNotice,
      index: 0,
      startMs: Date.now(),
      timeLeftSec: hasTimer ? req.timeMin * 60 : 0,
      hasTimer,
    });
  };

  const handleSelectOption = (optIdx: number) => {
    setSession((prev) => {
      if (!prev) return prev;
      const idx = prev.index;
      const q = prev.items[idx];
      if (prev.mode === "study" && prev.checked[idx]) return prev;

      const nextAnswers = [...prev.answers];
      const nextChecked = [...prev.checked];

      if (q.type === "multi") {
        const cur = new Set(nextAnswers[idx] || []);
        if (cur.has(optIdx)) cur.delete(optIdx);
        else cur.add(optIdx);
        nextAnswers[idx] = Array.from(cur).sort((a, b) => a - b);
      } else {
        nextAnswers[idx] = [optIdx];
        if (prev.mode === "study") {
          nextChecked[idx] = true;
        }
      }

      return { ...prev, answers: nextAnswers, checked: nextChecked };
    });
  };

  const handleConfirmStudy = () => {
    setSession((prev) => {
      if (!prev || prev.mode !== "study") return prev;
      const nextChecked = [...prev.checked];
      nextChecked[prev.index] = true;
      return { ...prev, checked: nextChecked };
    });
  };

  const handleBlank = () => {
    setSession((prev) => {
      if (!prev) return prev;
      const nextAnswers = [...prev.answers];
      const nextChecked = [...prev.checked];
      nextAnswers[prev.index] = [];
      if (prev.mode === "study") nextChecked[prev.index] = true;
      return { ...prev, answers: nextAnswers, checked: nextChecked };
    });
  };

  const handleRetryStudy = () => {
    setSession((prev) => {
      if (!prev || prev.mode !== "study") return prev;
      const nextAnswers = [...prev.answers];
      const nextChecked = [...prev.checked];
      nextAnswers[prev.index] = [];
      nextChecked[prev.index] = false;
      return { ...prev, answers: nextAnswers, checked: nextChecked };
    });
  };

  const handleToggleFlag = () => {
    setSession((prev) => {
      if (!prev) return prev;
      const nextFlagged = [...prev.flagged];
      nextFlagged[prev.index] = !nextFlagged[prev.index];
      return { ...prev, flagged: nextFlagged };
    });
  };

  const handleToggleMastered = async () => {
    if (!session || !bundle || !user) return;
    const q = session.items[session.index];
    if (q.isProcedural) {
      notify(
        tr(
          "Las preguntas procedurales se generan al vuelo y no se marcan como dominadas.",
          "Procedural questions are generated on the fly and cannot be marked as mastered."
        ),
        "info"
      );
      return;
    }
    const nextVal = !q.mastered;
    setSession((prev) => {
      if (!prev) return prev;
      const items = [...prev.items];
      items[prev.index] = { ...items[prev.index], mastered: nextVal };
      return { ...prev, items };
    });
    setBundle((prev) =>
      prev
        ? {
            ...prev,
            questions: prev.questions.map((item) =>
              item.id === q.id ? { ...item, mastered: nextVal } : item
            ),
          }
        : prev
    );
    try {
      await updateQuestion(user.uid, bundle.subject.id, q.id, {
        mastered: nextVal,
      });
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    }
  };

  const handleRegenProcedural = () => {
    if (!bundle) return;
    setSession((prev) => {
      if (!prev) return prev;
      const q = prev.items[prev.index];
      const fam = getProceduralByFamily(
        bundle.subject.hasProceduralBank,
        q.family
      );
      if (!fam) return prev;
      const fresh = shuffleQuestionForSession(fam.generate());
      const items = [...prev.items];
      const answers = [...prev.answers];
      const checked = [...prev.checked];
      items[prev.index] = fresh;
      answers[prev.index] = [];
      checked[prev.index] = false;
      return { ...prev, items, answers, checked };
    });
  };

  const requestFinishSession = async () => {
    if (!session) return;
    if (session.mode === "exam") {
      const blanks = session.answers.filter((a) => a.length === 0).length;
      if (blanks > 0) {
        const res = await askDialog({
          title: tr("Terminar examen", "Finish exam"),
          message: tr(
            `Tienes ${blanks} pregunta${
              blanks === 1 ? "" : "s"
            } en blanco. ¿Quieres finalizar y corregir ahora?`,
            `You have ${blanks} unanswered question${
              blanks === 1 ? "" : "s"
            }. Finish and grade now?`
          ),
          confirmLabel: tr("Terminar y corregir", "Finish & grade"),
          cancelLabel: tr("Seguir respondiendo", "Keep answering"),
        });
        if (res.action !== "confirm") return;
      }
    }
    await finishSession(session);
  };

  const handleQuitSession = async () => {
    const res = await askDialog({
      title: tr("Salir de la sesión", "Exit session"),
      message: tr(
        "Si sales ahora se perderá el progreso de esta sesión.",
        "If you exit now, progress in this session will be lost."
      ),
      confirmLabel: tr("Salir", "Exit"),
      cancelLabel: tr("Continuar", "Continue"),
      danger: true,
    });
    if (res.action === "confirm") {
      setSession(null);
    }
  };

  const handleNext = () => {
    if (!session || !bundle) return;
    if (session.index < session.items.length - 1) {
      setSession((prev) => (prev ? { ...prev, index: prev.index + 1 } : prev));
      return;
    }

    if (session.infinite) {
      const extra = buildSessionBatch({
        questions: bundle.questions,
        hasProceduralBank: bundle.subject.hasProceduralBank,
        scope: session.scope,
        count: 5,
        originFilter: session.originFilter,
        officialPct: session.officialPct,
        types: session.types,
        includeMastered: session.includeMastered,
        usedIds: session.usedIds,
        usedFamilies: session.usedFamilies,
        usedConcepts: session.usedConcepts,
      });
      if (extra.items.length > 0) {
        setSession((prev) =>
          prev
            ? {
                ...prev,
                items: [...prev.items, ...extra.items],
                answers: [...prev.answers, ...extra.items.map(() => [])],
                checked: [...prev.checked, ...extra.items.map(() => false)],
                flagged: [...prev.flagged, ...extra.items.map(() => false)],
                usedIds: extra.usedIds,
                usedFamilies: extra.usedFamilies,
                usedConcepts: extra.usedConcepts,
                index: prev.index + 1,
              }
            : prev
        );
        return;
      }
    }

    void requestFinishSession();
  };

  const handlePracticeTopic = (topicId: string) => {
    if (!bundle) return;
    const topic = bundle.topics.find((t) => t.id === topicId);
    const hasMulti = bundle.questions.some(
      (q) => q.topicId === topicId && q.type === "multi"
    );
    void launchSession({
      mode: "study",
      scope: {
        mode: "topic",
        blockId: topic?.blockId || null,
        topicId,
        blockIds: [],
        topicIds: [],
      },
      count: 10,
      infinite: false,
      timeMin: 0,
      penalty: bundle.subject.studyPenalty,
      originFilter: "mixed",
      officialPct: bundle.subject.officialPct,
      types: ["single", "tf", "multi"],
      multiCriterion: hasMulti ? "partial" : null,
      partialFloor: "zero",
      includeMastered: true,
    });
  };

  const handleRetryWrong = () => {
    if (!summary || !bundle) return;
    const wrongItems = summary.records
      .filter((r) => r.result.status === "bad" || r.result.status === "partial")
      .map((r) => shuffleQuestionForSession(r.question));
    if (wrongItems.length === 0) {
      notify(
        tr(
          "No hay fallos ni parciales que repasar.",
          "No wrong or partial answers to review."
        ),
        "ok"
      );
      return;
    }
    const hasMulti = wrongItems.some((q) => q.type === "multi");
    setSummary(null);
    setSession({
      subjectId: bundle.subject.id,
      mode: "study",
      scope: {
        mode: "all",
        blockId: null,
        topicId: null,
        blockIds: [],
        topicIds: [],
      },
      types: ["single", "tf", "multi"],
      originFilter: "mixed",
      officialPct: bundle.subject.officialPct,
      penalty: summary.penalty,
      multiCriterion: hasMulti ? summary.multiCriterion || "partial" : null,
      partialFloor: summary.partialFloor,
      includeMastered: true,
      infinite: false,
      items: wrongItems,
      answers: wrongItems.map(() => []),
      checked: wrongItems.map(() => false),
      flagged: wrongItems.map(() => false),
      usedIds: new Set(wrongItems.map((q) => q.id)),
      usedFamilies: new Set(),
      usedConcepts: new Set(),
      mixNotice: "",
      index: 0,
      startMs: Date.now(),
      timeLeftSec: 0,
      hasTimer: false,
    });
  };

  const handleClearHistory = async () => {
    if (!user || !bundle) return;
    const res = await askDialog({
      title: tr("Vaciar historial", "Clear history"),
      message: tr(
        `¿Seguro que quieres borrar el historial de exámenes de «${bundle.subject.name}»?`,
        `Are you sure you want to clear the exam history for “${bundle.subject.name}”?`
      ),
      confirmLabel: tr("Vaciar historial", "Clear history"),
      cancelLabel: tr("Cancelar", "Cancel"),
      danger: true,
    });
    if (res.action !== "confirm") return;
    try {
      await clearExamHistory(user.uid, bundle.subject.id);
      setBundle((prev) => (prev ? { ...prev, examHistory: [] } : prev));
      notify(tr("Historial vaciado.", "History cleared."), "ok");
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    }
  };

  // =========================================================================
  // CRUD de Asignaturas, Bloques, Temas, Archivos, Banco y Cobertura
  // =========================================================================

  const handleCreateSubject = async (data: SubjectDoc) => {
    if (!user) return;
    try {
      const created = await createSubject(user.uid, data);
      setSubjects((prev) => [...prev, created]);
      setActiveSubjectId(created.id);
      await updateUserActiveSubject(user.uid, created.id);
      await loadSubjectData(user.uid, created);
      notify(
        tr(
          `Asignatura «${created.name}» creada.`,
          `Subject “${created.name}” created.`
        ),
        "ok"
      );
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
      throw err;
    }
  };

  const handleUpdateSubject = async (id: string, patch: Partial<SubjectDoc>) => {
    if (!user) return;
    try {
      await updateSubject(user.uid, id, patch);
      setSubjects((prev) =>
        prev.map((s) => (s.id === id ? { ...s, ...patch } : s))
      );
      setBundle((prev) =>
        prev && prev.subject.id === id
          ? { ...prev, subject: { ...prev.subject, ...patch } }
          : prev
      );
      notify(tr("Asignatura actualizada.", "Subject updated."), "ok");
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
      throw err;
    }
  };

  const handleDuplicateSubject = async (id: string) => {
    if (!user) return;
    const srcSubj = subjects.find((s) => s.id === id);
    if (!srcSubj) return;
    try {
      setDataLoading(true);
      const srcBundle =
        bundle && bundle.subject.id === id
          ? bundle
          : await fetchSubjectBundle(user.uid, srcSubj);
      const newSubj = await createSubject(user.uid, {
        ...srcSubj,
        name: `${srcSubj.name} (${tr("copia", "copy")})`,
        streak: 0,
        bestStreak: 0,
        totalSolved: 0,
      });

      const blockMap = new Map<string, string>();
      const topicMap = new Map<string, string>();
      const treePayload = srcBundle.blocks.map((b) => ({
        data: {
          name: b.name,
          colorHex: b.colorHex,
          orderIndex: b.orderIndex,
        },
        topics: srcBundle.topics
          .filter((t) => t.blockId === b.id)
          .map((t) => ({ name: t.name, desc: t.desc })),
      }));
      const orphanTopics = srcBundle.topics.filter(
        (t) => !srcBundle.blocks.some((b) => b.id === t.blockId)
      );
      if (treePayload.length > 0) {
        const createdTree = await createTreeBatch(user.uid, newSubj.id, treePayload);
        srcBundle.blocks.forEach((oldBlk, bi) => {
          const newBlk = createdTree.blocks[bi];
          if (!newBlk) return;
          blockMap.set(oldBlk.id, newBlk.id);
          const oldTopics = srcBundle.topics.filter((t) => t.blockId === oldBlk.id);
          const newTopicsForBlk = createdTree.topics.filter((t) => t.blockId === newBlk.id);
          oldTopics.forEach((ot, ti) => {
            if (newTopicsForBlk[ti]) topicMap.set(ot.id, newTopicsForBlk[ti].id);
          });
        });
      }
      for (const t of orphanTopics) {
        const nt = await createTopic(user.uid, newSubj.id, {
          blockId: "",
          name: t.name,
          desc: t.desc,
        });
        topicMap.set(t.id, nt.id);
      }

      if (srcBundle.questions.length > 0) {
        await createQuestionsBatch(
          user.uid,
          newSubj.id,
          srcBundle.questions.map((q) => ({
            type: q.type,
            origin: q.origin,
            blockId: blockMap.get(q.blockId) || "",
            topicId: topicMap.get(q.topicId) || "unclassified",
            family: q.family,
            concept: q.concept,
            classificationConfidence: q.classificationConfidence,
            sourceSection: q.sourceSection,
            sourceQuote: q.sourceQuote,
            prompt: q.prompt,
            visualText: q.visualText,
            options: q.options,
            correctIndices: q.correctIndices,
            explanation: q.explanation,
            seenCount: 0,
            correctCount: 0,
            wrongCount: 0,
            partialCount: 0,
            lastSeenMs: 0,
            mastered: false,
          }))
        );
      }

      setSubjects((prev) => [...prev, newSubj]);
      setActiveSubjectId(newSubj.id);
      await updateUserActiveSubject(user.uid, newSubj.id);
      await loadSubjectData(user.uid, newSubj);
      notify(
        tr(
          `Asignatura duplicada como «${newSubj.name}».`,
          `Subject duplicated as “${newSubj.name}”.`
        ),
        "ok"
      );
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    } finally {
      setDataLoading(false);
    }
  };

  const handleDeleteSubject = async (id: string) => {
    if (!user) return;
    if (subjects.length <= 1) {
      notify(
        tr(
          "Debes conservar al menos una asignatura.",
          "You must keep at least one subject."
        ),
        "warn"
      );
      return;
    }
    try {
      setDataLoading(true);
      await deleteSubjectDeep(user.uid, id);
      await deleteFiguresBySubject(user.uid, id);
      bundleCacheRef.current.delete(id);
      const remaining = subjects.filter((s) => s.id !== id);
      setSubjects(remaining);
      const next = remaining[0];
      setActiveSubjectId(next.id);
      await updateUserActiveSubject(user.uid, next.id);
      await loadSubjectData(user.uid, next);
      notify(tr("Asignatura eliminada.", "Subject deleted."), "ok");
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    } finally {
      setDataLoading(false);
    }
  };

  const handleAddBlock = async (data: BlockDoc) => {
    if (!user || !bundle) return;
    try {
      const created = await createBlock(user.uid, bundle.subject.id, data);
      setBundle((prev) =>
        prev
          ? {
              ...prev,
              blocks: [...prev.blocks, created].sort(
                (a, b) => a.orderIndex - b.orderIndex
              ),
            }
          : prev
      );
      notify(
        tr(`Bloque «${created.name}» añadido.`, `Block “${created.name}” added.`),
        "ok"
      );
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    }
  };

  const handleUpdateBlock = async (id: string, patch: Partial<BlockDoc>) => {
    if (!user || !bundle) return;
    try {
      await updateBlock(user.uid, bundle.subject.id, id, patch);
      setBundle((prev) =>
        prev
          ? {
              ...prev,
              blocks: prev.blocks
                .map((b) => (b.id === id ? { ...b, ...patch } : b))
                .sort((a, b) => a.orderIndex - b.orderIndex),
            }
          : prev
      );
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    }
  };

  const handleReorderBlocks = async (reordered: Block[]) => {
    if (!user || !bundle) return;
    try {
      const updated = reordered.map((b, idx) => ({ ...b, orderIndex: idx + 1 }));
      setBundle((prev) => (prev ? { ...prev, blocks: updated } : prev));
      await Promise.all(
        updated.map((b) =>
          updateBlock(user.uid, bundle.subject.id, b.id, {
            orderIndex: b.orderIndex,
          })
        )
      );
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    }
  };

  const handleDeleteBlock = async (id: string) => {
    if (!user || !bundle) return;
    try {
      const blockTopics = bundle.topics.filter((t) => t.blockId === id);
      const affectedQ = bundle.questions.filter((q) => q.blockId === id);

      if (affectedQ.length > 0) {
        await batchUpdateQuestions(
          user.uid,
          bundle.subject.id,
          affectedQ.map((q) => ({
            id: q.id,
            patch: {
              blockId: "",
              topicId: "unclassified",
              classificationConfidence: "low",
            },
          }))
        );
      }
      for (const t of blockTopics) {
        await deleteTopic(user.uid, bundle.subject.id, t.id);
      }
      await deleteBlock(user.uid, bundle.subject.id, id);

      setBundle((prev) =>
        prev
          ? {
              ...prev,
              blocks: prev.blocks.filter((b) => b.id !== id),
              topics: prev.topics.filter((t) => t.blockId !== id),
              questions: prev.questions.map((q) =>
                q.blockId === id
                  ? {
                      ...q,
                      blockId: "",
                      topicId: "unclassified",
                      classificationConfidence: "low",
                    }
                  : q
              ),
            }
          : prev
      );
      notify(
        affectedQ.length > 0
          ? tr(
              `Bloque eliminado. ${affectedQ.length} preguntas quedaron sin clasificar.`,
              `Block deleted. ${affectedQ.length} questions were moved to unclassified.`
            )
          : tr("Bloque eliminado.", "Block deleted."),
        "ok"
      );
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    }
  };

  const handleAddTopic = async (blockId: string, name: string) => {
    if (!user || !bundle) return;
    try {
      const created = await createTopic(user.uid, bundle.subject.id, {
        blockId,
        name,
        desc: "",
      });
      setBundle((prev) =>
        prev ? { ...prev, topics: [...prev.topics, created] } : prev
      );
      notify(
        tr(`Tema «${created.name}» añadido.`, `Topic “${created.name}” added.`),
        "ok"
      );
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    }
  };

  const handleRenameTopic = async (id: string, name: string) => {
    if (!user || !bundle) return;
    try {
      await updateTopic(user.uid, bundle.subject.id, id, { name });
      setBundle((prev) =>
        prev
          ? {
              ...prev,
              topics: prev.topics.map((t) => (t.id === id ? { ...t, name } : t)),
            }
          : prev
      );
      notify(tr("Tema renombrado.", "Topic renamed."), "ok");
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    }
  };

  const handleMoveTopic = async (id: string, targetBlockId: string) => {
    if (!user || !bundle) return;
    try {
      await updateTopic(user.uid, bundle.subject.id, id, {
        blockId: targetBlockId,
      });
      const affected = bundle.questions.filter((q) => q.topicId === id);
      if (affected.length > 0) {
        await batchUpdateQuestions(
          user.uid,
          bundle.subject.id,
          affected.map((q) => ({
            id: q.id,
            patch: { blockId: targetBlockId },
          }))
        );
      }
      setBundle((prev) =>
        prev
          ? {
              ...prev,
              topics: prev.topics.map((t) =>
                t.id === id ? { ...t, blockId: targetBlockId } : t
              ),
              questions: prev.questions.map((q) =>
                q.topicId === id ? { ...q, blockId: targetBlockId } : q
              ),
            }
          : prev
      );
      notify(tr("Tema movido de bloque.", "Topic moved."), "ok");
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    }
  };

  const handleMergeTopic = async (srcId: string, dstId: string) => {
    if (!user || !bundle || srcId === dstId) return;
    const dst = bundle.topics.find((t) => t.id === dstId);
    if (!dst) return;
    try {
      const affected = bundle.questions.filter((q) => q.topicId === srcId);
      if (affected.length > 0) {
        await batchUpdateQuestions(
          user.uid,
          bundle.subject.id,
          affected.map((q) => ({
            id: q.id,
            patch: { blockId: dst.blockId, topicId: dst.id },
          }))
        );
      }
      await deleteTopic(user.uid, bundle.subject.id, srcId);
      setBundle((prev) =>
        prev
          ? {
              ...prev,
              topics: prev.topics.filter((t) => t.id !== srcId),
              questions: prev.questions.map((q) =>
                q.topicId === srcId
                  ? { ...q, blockId: dst.blockId, topicId: dst.id }
                  : q
              ),
            }
          : prev
      );
      notify(
        tr(`Temas fusionados en «${dst.name}».`, `Topics merged into “${dst.name}”.`),
        "ok"
      );
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    }
  };

  const handleDeleteTopic = async (id: string) => {
    if (!user || !bundle) return;
    try {
      const affected = bundle.questions.filter((q) => q.topicId === id);
      if (affected.length > 0) {
        await batchUpdateQuestions(
          user.uid,
          bundle.subject.id,
          affected.map((q) => ({
            id: q.id,
            patch: {
              topicId: "unclassified",
              classificationConfidence: "low",
            },
          }))
        );
      }
      await deleteTopic(user.uid, bundle.subject.id, id);
      setBundle((prev) =>
        prev
          ? {
              ...prev,
              topics: prev.topics.filter((t) => t.id !== id),
              questions: prev.questions.map((q) =>
                q.topicId === id
                  ? {
                      ...q,
                      topicId: "unclassified",
                      classificationConfidence: "low",
                    }
                  : q
              ),
            }
          : prev
      );
      notify(tr("Tema eliminado.", "Topic deleted."), "ok");
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    }
  };

  const handleSaveSourceFile = async (
    fileDoc: SourceFileDoc,
    chunks: Array<{
      title: string;
      blockId: string;
      topicId: string;
      content: string;
      orderIndex: number;
    }>
  ): Promise<SourceFile> => {
    if (!user || !bundle)
      throw new Error(tr("Sesión o asignatura no disponible.", "Session or subject unavailable."));
    const saved = await createSourceFileWithChunks(
      user.uid,
      bundle.subject.id,
      fileDoc,
      chunks
    );
    setBundle((prev) =>
      prev ? { ...prev, sourceFiles: [...prev.sourceFiles, saved] } : prev
    );
    return saved;
  };

  const handleUpdateSourceFile = async (
    fileId: string,
    patch: Partial<SourceFileDoc>
  ) => {
    if (!user || !bundle) return;
    await updateSourceFile(user.uid, bundle.subject.id, fileId, patch);
    setBundle((prev) =>
      prev
        ? {
            ...prev,
            sourceFiles: prev.sourceFiles.map((f) =>
              f.id === fileId ? { ...f, ...patch } : f
            ),
          }
        : prev
    );
  };

  const handleDeleteSourceFile = async (fileId: string) => {
    if (!user || !bundle) return;
    const res = await askDialog({
      title: tr("Eliminar archivo", "Delete file"),
      message: tr(
        "Se eliminarán los metadatos y fragmentos de texto de este archivo. Las preguntas ya guardadas en el banco se conservarán.",
        "This file's metadata and text chunks will be deleted. Questions already saved in the bank will be kept."
      ),
      confirmLabel: tr("Eliminar", "Delete"),
      cancelLabel: tr("Cancelar", "Cancel"),
      danger: true,
    });
    if (res.action !== "confirm") return;
    try {
      await deleteSourceFileDeep(user.uid, bundle.subject.id, fileId);
      await deleteFiguresByFile(user.uid, bundle.subject.id, fileId);
      setFigures((prev) => prev.filter((fg) => fg.sourceFileId !== fileId));
      setBundle((prev) =>
        prev
          ? {
              ...prev,
              sourceFiles: prev.sourceFiles.filter((f) => f.id !== fileId),
            }
          : prev
      );
      notify(tr("Archivo eliminado.", "File deleted."), "ok");
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    }
  };

  const handleUpdateFigure = async (
    figureId: string,
    patch: Partial<Pick<VisualFigureMeta, "title" | "caption" | "kind" | "blockId">>
  ) => {
    const updated = await updateFigureMeta(figureId, patch);
    if (updated) {
      setFigures((prev) => prev.map((f) => (f.id === figureId ? updated : f)));
      notify(tr("Figura actualizada.", "Figure updated."), "ok");
    }
  };

  const handleDeleteFigure = async (figureId: string) => {
    const res = await askDialog({
      title: tr("Eliminar figura", "Delete figure"),
      message: tr(
        "Se eliminará este recorte de la biblioteca local de este dispositivo. Las preguntas que lo usaban mostrarán un aviso.",
        "This crop will be removed from this device's local library. Questions using it will show a placeholder note."
      ),
      confirmLabel: tr("Eliminar", "Delete"),
      cancelLabel: tr("Cancelar", "Cancel"),
      danger: true,
    });
    if (res.action !== "confirm") return;
    await deleteFigureById(figureId);
    setFigures((prev) => prev.filter((f) => f.id !== figureId));
    notify(tr("Figura eliminada de la biblioteca.", "Figure removed from library."), "ok");
  };

  const handleLoadFileChunks = async (fileId: string): Promise<SourceChunk[]> => {
    if (!user || !bundle) return [];
    return fetchFileChunks(user.uid, bundle.subject.id, fileId);
  };

  const handleMarkChunksUsed = async (
    fileId: string,
    chunks: SourceChunk[],
    totalCoveredCount: number
  ) => {
    if (!user || !bundle) return;
    await markChunksUsed(
      user.uid,
      bundle.subject.id,
      fileId,
      chunks,
      totalCoveredCount
    );
    setBundle((prev) =>
      prev
        ? {
            ...prev,
            sourceFiles: prev.sourceFiles.map((f) =>
              f.id === fileId
                ? { ...f, coveredChunkCount: totalCoveredCount }
                : f
            ),
          }
        : prev
    );
  };

  const handleApplyDetectedTree = async (
    blocksToAdd: Array<{
      data: BlockDoc;
      topics: Array<{ name: string; desc: string }>;
    }>
  ): Promise<{ blocks: Block[]; topics: Topic[] }> => {
    if (!user || !bundle) return { blocks: [], topics: [] };

    const existingBlockByKey = new Map<string, Block>();
    for (const b of bundle.blocks) {
      existingBlockByKey.set(normText(b.name), b);
    }

    const existingTopicKeysByBlock = new Map<string, Set<string>>();
    for (const t of bundle.topics) {
      const set = existingTopicKeysByBlock.get(t.blockId) || new Set<string>();
      set.add(normText(t.name));
      existingTopicKeysByBlock.set(t.blockId, set);
    }

    const seenNewBlockKeys = new Set<string>();
    const newBlocksPayload: Array<{
      data: BlockDoc;
      topics: Array<{ name: string; desc: string }>;
    }> = [];
    const topicsForExistingBlocks: Array<{
      blockId: string;
      name: string;
      desc: string;
    }> = [];
    let skippedDupBlocks = 0;
    let skippedDupTopics = 0;

    for (const item of blocksToAdd) {
      const bKey = normText(item.data.name);
      if (!bKey) continue;

      const existingBlock = existingBlockByKey.get(bKey);
      if (existingBlock) {
        skippedDupBlocks += 1;
        const tKeys =
          existingTopicKeysByBlock.get(existingBlock.id) || new Set<string>();
        existingTopicKeysByBlock.set(existingBlock.id, tKeys);
        for (const t of item.topics) {
          const tKey = normText(t.name);
          if (!tKey) continue;
          if (tKeys.has(tKey)) {
            skippedDupTopics += 1;
            continue;
          }
          tKeys.add(tKey);
          topicsForExistingBlocks.push({
            blockId: existingBlock.id,
            name: t.name.trim(),
            desc: t.desc.trim(),
          });
        }
        continue;
      }

      if (seenNewBlockKeys.has(bKey)) {
        skippedDupBlocks += 1;
        continue;
      }
      seenNewBlockKeys.add(bKey);

      const seenTopicKeys = new Set<string>();
      const cleanTopics: Array<{ name: string; desc: string }> = [];
      for (const t of item.topics) {
        const tKey = normText(t.name);
        if (!tKey) continue;
        if (seenTopicKeys.has(tKey)) {
          skippedDupTopics += 1;
          continue;
        }
        seenTopicKeys.add(tKey);
        cleanTopics.push({ name: t.name.trim(), desc: t.desc.trim() });
      }
      newBlocksPayload.push({ data: item.data, topics: cleanTopics });
    }

    const createdBlocks: Block[] = [];
    const createdTopics: Topic[] = [];

    if (newBlocksPayload.length > 0) {
      const res = await createTreeBatch(
        user.uid,
        bundle.subject.id,
        newBlocksPayload
      );
      createdBlocks.push(...res.blocks);
      createdTopics.push(...res.topics);
    }

    for (const t of topicsForExistingBlocks) {
      const nt = await createTopic(user.uid, bundle.subject.id, {
        blockId: t.blockId,
        name: t.name,
        desc: t.desc,
      });
      createdTopics.push(nt);
    }

    const nextBlocks = [...bundle.blocks, ...createdBlocks].sort(
      (a, b) => a.orderIndex - b.orderIndex
    );
    const nextTopics = [...bundle.topics, ...createdTopics];
    setBundle((prev) =>
      prev ? { ...prev, blocks: nextBlocks, topics: nextTopics } : prev
    );

    if (skippedDupBlocks > 0 || skippedDupTopics > 0) {
      notify(
        tr(
          `Se omitieron duplicados ya existentes (${skippedDupBlocks} bloque(s), ${skippedDupTopics} tema(s)).`,
          `Skipped existing duplicates (${skippedDupBlocks} block(s), ${skippedDupTopics} topic(s)).`
        ),
        "info"
      );
    }
    return { blocks: nextBlocks, topics: nextTopics };
  };

  const handleSaveQuestionsBatch = async (items: QuestionDoc[]) => {
    if (!user || !bundle || items.length === 0) return;
    const saved = await createQuestionsBatch(user.uid, bundle.subject.id, items);
    setBundle((prev) =>
      prev ? { ...prev, questions: [...prev.questions, ...saved] } : prev
    );
    notify(
      tr(
        `${saved.length} preguntas guardadas en el banco.`,
        `${saved.length} questions saved to the bank.`
      ),
      "ok"
    );
  };

  const handleCreateQuestion = async (data: QuestionDoc) => {
    if (!user || !bundle) return;
    try {
      const created = await createQuestion(user.uid, bundle.subject.id, data);
      setBundle((prev) =>
        prev ? { ...prev, questions: [...prev.questions, created] } : prev
      );
      notify(tr("Pregunta añadida al banco.", "Question added to bank."), "ok");
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
      throw err;
    }
  };

  const handleUpdateQuestion = async (
    id: string,
    patch: Partial<QuestionDoc>
  ) => {
    if (!user || !bundle) return;
    try {
      await updateQuestion(user.uid, bundle.subject.id, id, patch);
      setBundle((prev) =>
        prev
          ? {
              ...prev,
              questions: prev.questions.map((q) =>
                q.id === id ? { ...q, ...patch } : q
              ),
            }
          : prev
      );
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
      throw err;
    }
  };

  const handleDeleteQuestion = async (id: string) => {
    if (!user || !bundle) return;
    try {
      await deleteQuestion(user.uid, bundle.subject.id, id);
      setBundle((prev) =>
        prev
          ? { ...prev, questions: prev.questions.filter((q) => q.id !== id) }
          : prev
      );
      notify(tr("Pregunta eliminada.", "Question deleted."), "ok");
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    }
  };

  const handleResetSeen = async () => {
    if (!user || !bundle) return;
    const res = await askDialog({
      title: tr("Reiniciar estadísticas", "Reset statistics"),
      message: tr(
        "Se pondrán a cero los aciertos, fallos, vistas y progreso de fragmentos de esta asignatura. Las preguntas se conservan.",
        "Correct, wrong, seen counts, and chunk progress for this subject will be reset to zero. Your questions are kept."
      ),
      confirmLabel: tr("Reiniciar", "Reset"),
      cancelLabel: tr("Cancelar", "Cancel"),
      danger: true,
    });
    if (res.action !== "confirm") return;
    try {
      if (bundle.questions.length > 0) {
        await batchUpdateQuestions(
          user.uid,
          bundle.subject.id,
          bundle.questions.map((q) => ({
            id: q.id,
            patch: {
              seenCount: 0,
              correctCount: 0,
              wrongCount: 0,
              partialCount: 0,
              lastSeenMs: 0,
            },
          }))
        );
      }
      for (const f of bundle.sourceFiles) {
        await resetFileChunksCoverage(user.uid, bundle.subject.id, f.id);
      }
      setBundle((prev) =>
        prev
          ? {
              ...prev,
              questions: prev.questions.map((q) => ({
                ...q,
                seenCount: 0,
                correctCount: 0,
                wrongCount: 0,
                partialCount: 0,
                lastSeenMs: 0,
              })),
              sourceFiles: prev.sourceFiles.map((f) => ({
                ...f,
                coveredChunkCount: 0,
              })),
            }
          : prev
      );
      notify(tr("Estadísticas reiniciadas.", "Statistics reset."), "ok");
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    }
  };

  const handleResetMastered = async () => {
    if (!user || !bundle) return;
    const mastered = bundle.questions.filter((q) => q.mastered);
    if (mastered.length === 0) {
      notify(
        tr(
          "No hay preguntas marcadas como dominadas.",
          "There are no questions marked as mastered."
        ),
        "info"
      );
      return;
    }
    const res = await askDialog({
      title: tr("Desmarcar dominadas", "Unmark mastered"),
      message: tr(
        `Se desmarcarán ${mastered.length} preguntas como dominadas para que vuelvan a salir en tus tests.`,
        `${mastered.length} questions will be unmarked as mastered so they appear in quizzes again.`
      ),
      confirmLabel: tr("Desmarcar todas", "Unmark all"),
      cancelLabel: tr("Cancelar", "Cancel"),
    });
    if (res.action !== "confirm") return;
    try {
      await batchUpdateQuestions(
        user.uid,
        bundle.subject.id,
        mastered.map((q) => ({ id: q.id, patch: { mastered: false } }))
      );
      setBundle((prev) =>
        prev
          ? {
              ...prev,
              questions: prev.questions.map((q) => ({ ...q, mastered: false })),
            }
          : prev
      );
      notify(tr("Preguntas dominadas desmarcadas.", "Mastered questions cleared."), "ok");
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    }
  };

  // =========================================================================
  // Exportar / Importar copia JSON (Fusionar o Reemplazar)
  // =========================================================================

  const handleExportJson = async () => {
    if (!user) return;
    try {
      setDataLoading(true);
      const allSubjects = await fetchSubjects(user.uid);
      const exportedBundles: ExportBundlePayload[] = [];

      for (const s of allSubjects) {
        const b = await fetchSubjectBundle(user.uid, s);
        const filesWithChunks = await Promise.all(
          b.sourceFiles.map(async (f) => {
            const chunks = await fetchFileChunks(user.uid, s.id, f.id);
            return {
              id: f.id,
              name: f.name,
              mimeType: f.mimeType,
              role: f.role,
              sizeBytes: f.sizeBytes,
              chunkCount: chunks.length,
              coveredChunkCount: f.coveredChunkCount,
              styleSummary: f.styleSummary,
              chunks: chunks.map((c) => ({
                id: c.id,
                title: c.title,
                blockId: c.blockId,
                topicId: c.topicId,
                content: c.content,
                orderIndex: c.orderIndex,
                askedCount: c.askedCount,
                lastUsedMs: c.lastUsedMs,
              })),
            };
          })
        );

        exportedBundles.push({
          subject: {
            id: s.id,
            name: s.name,
            desc: s.desc,
            examCount: s.examCount,
            examTimeMin: s.examTimeMin,
            passScore: s.passScore,
            penalty: s.penalty,
            defaultOptsCount: s.defaultOptsCount,
            officialPct: s.officialPct,
            studyLen: s.studyLen,
            studyPenalty: s.studyPenalty,
            streak: s.streak,
            bestStreak: s.bestStreak,
            totalSolved: s.totalSolved,
            hasProceduralBank: s.hasProceduralBank,
          },
          blocks: b.blocks,
          topics: b.topics,
          questions: b.questions,
          sourceFiles: filesWithChunks,
          examHistory: b.examHistory,
        });
      }

      const payload: ExportPayload = {
        app: "RedUni",
        version: 1,
        exportedAt: new Date().toISOString(),
        activeSubjectId: activeSubject?.id || "",
        bundles: exportedBundles,
      };

      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `reduni-copia-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      notify(tr("Copia JSON exportada correctamente.", "JSON backup exported."), "ok");
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    } finally {
      setDataLoading(false);
    }
  };

  const handleImportJson = async (file: File) => {
    if (!user) return;
    let parsed: ExportPayload;
    try {
      const text = await file.text();
      const raw = JSON.parse(text) as Partial<ExportPayload>;
      if (!raw || !Array.isArray(raw.bundles) || raw.bundles.length === 0) {
        throw new Error(
          tr(
            "El archivo JSON no contiene asignaturas válidas de RedUni.",
            "The JSON file does not contain valid RedUni subjects."
          )
        );
      }
      parsed = raw as ExportPayload;
    } catch (err) {
      notify(
        err instanceof Error
          ? err.message
          : tr("No se pudo leer el archivo JSON.", "Could not read the JSON file."),
        "bad"
      );
      return;
    }

    let importMode: "merge" | "replace" = "merge";
    if (subjects.length > 0) {
      const choice = await askDialog({
        title: tr("Importar copia JSON", "Import JSON backup"),
        message: tr(
          `Se encontraron ${parsed.bundles.length} asignatura(s) en el archivo. Ya tienes ${subjects.length} asignatura(s) en tu cuenta. ¿Deseas fusionar los datos o reemplazar todo lo actual?`,
          `Found ${parsed.bundles.length} subject(s) in the file. You already have ${subjects.length} subject(s) in your account. Merge data or replace everything?`
        ),
        confirmLabel: tr("Fusionar", "Merge"),
        secondaryLabel: tr("Reemplazar", "Replace"),
        cancelLabel: tr("Cancelar", "Cancel"),
      });
      if (choice.action === "cancel") return;
      importMode = choice.action === "secondary" ? "replace" : "merge";
    }

    setDataLoading(true);
    try {
      const previousSubjects = [...subjects];
      const createdSubjects: Subject[] = [];

      // Escribir primero todas las asignaturas importadas (con lotes para bloques/temas)
      // para no dejar la cuenta vacía si falla la conexión en modo Reemplazar.
      for (const b of parsed.bundles) {
        if (!b.subject || typeof b.subject.name !== "string") continue;
        const createdSubj = await createSubject(user.uid, {
          name: String(b.subject.name || "Asignatura importada"),
          desc: String(b.subject.desc || ""),
          examCount: Number(b.subject.examCount) || 10,
          examTimeMin: Number(b.subject.examTimeMin ?? 15),
          passScore: Number(b.subject.passScore ?? 5),
          penalty: Number(b.subject.penalty ?? 1 / 3),
          defaultOptsCount: Number(b.subject.defaultOptsCount) || 4,
          officialPct: Number(b.subject.officialPct ?? 50),
          studyLen: Number(b.subject.studyLen ?? 10),
          studyPenalty: Number(b.subject.studyPenalty ?? 0),
          streak: Number(b.subject.streak) || 0,
          bestStreak: Number(b.subject.bestStreak) || 0,
          totalSolved: Number(b.subject.totalSolved) || 0,
          hasProceduralBank: Boolean(b.subject.hasProceduralBank),
        });
        createdSubjects.push(createdSubj);

        const blockMap = new Map<string, string>();
        const topicMap = new Map<string, string>();
        const srcBlocks = b.blocks || [];
        const srcTopics = b.topics || [];
        const treePayload = srcBlocks.map((blk) => ({
          data: {
            name: String(blk.name || "Bloque"),
            colorHex: String(blk.colorHex || "#38BDF8"),
            orderIndex: Number(blk.orderIndex ?? 1),
          },
          topics: srcTopics
            .filter((top) => blk.id && top.blockId === blk.id)
            .map((top) => ({
              name: String(top.name || "Tema"),
              desc: String(top.desc || ""),
            })),
        }));

        if (treePayload.length > 0) {
          const createdTree = await createTreeBatch(
            user.uid,
            createdSubj.id,
            treePayload
          );
          srcBlocks.forEach((oldBlk, bi) => {
            const newBlk = createdTree.blocks[bi];
            if (!newBlk) return;
            if (oldBlk.id) blockMap.set(oldBlk.id, newBlk.id);
            const oldTopics = srcTopics.filter(
              (top) => oldBlk.id && top.blockId === oldBlk.id
            );
            const newTopicsForBlk = createdTree.topics.filter(
              (t) => t.blockId === newBlk.id
            );
            oldTopics.forEach((ot, ti) => {
              if (ot.id && newTopicsForBlk[ti]) {
                topicMap.set(ot.id, newTopicsForBlk[ti].id);
              }
            });
          });
        }

        const orphanTopics = srcTopics.filter(
          (top) => !top.blockId || !srcBlocks.some((blk) => blk.id && blk.id === top.blockId)
        );
        for (const top of orphanTopics) {
          const nt = await createTopic(user.uid, createdSubj.id, {
            blockId: (top.blockId && blockMap.get(top.blockId)) || "",
            name: String(top.name || "Tema"),
            desc: String(top.desc || ""),
          });
          if (top.id) topicMap.set(top.id, nt.id);
        }

        const qDocs: QuestionDoc[] = (b.questions || [])
          .filter(
            (q) =>
              q &&
              typeof q.prompt === "string" &&
              Array.isArray(q.options) &&
              q.options.length >= 2
          )
          .map((q) => ({
            type:
              q.type === "tf" || q.type === "multi" ? q.type : "single",
            origin:
              q.origin === "official" || q.origin === "extra"
                ? q.origin
                : "variant",
            blockId: (q.blockId && blockMap.get(q.blockId)) || "",
            topicId:
              q.topicId && topicMap.has(q.topicId)
                ? topicMap.get(q.topicId)!
                : "unclassified",
            family: String(q.family || ""),
            concept: String(q.concept || ""),
            classificationConfidence:
              q.classificationConfidence === "low" ? "low" : "high",
            sourceSection: String(q.sourceSection || ""),
            sourceQuote: String(q.sourceQuote || ""),
            prompt: String(q.prompt),
            visualText: String(q.visualText || ""),
            options: q.options.map((o) => String(o)).slice(0, 6),
            correctIndices: Array.isArray(q.correctIndices)
              ? q.correctIndices.map((i) => Number(i))
              : [0],
            explanation: String(q.explanation || ""),
            seenCount: Number(q.seenCount) || 0,
            correctCount: Number(q.correctCount) || 0,
            wrongCount: Number(q.wrongCount) || 0,
            partialCount: Number(q.partialCount) || 0,
            lastSeenMs: Number(q.lastSeenMs) || 0,
            mastered: Boolean(q.mastered),
          }));

        if (qDocs.length > 0) {
          await createQuestionsBatch(user.uid, createdSubj.id, qDocs);
        }

        for (const f of b.sourceFiles || []) {
          const chunks = (f.chunks || []).map((c, idx) => ({
            title: String(c.title || `Parte ${idx + 1}`),
            blockId: (c.blockId && blockMap.get(c.blockId)) || "",
            topicId:
              c.topicId && topicMap.has(c.topicId)
                ? topicMap.get(c.topicId)!
                : "unclassified",
            content: String(c.content || ""),
            orderIndex: Number(c.orderIndex ?? idx),
          }));
          await createSourceFileWithChunks(
            user.uid,
            createdSubj.id,
            {
              name: String(f.name || "archivo"),
              mimeType: String(f.mimeType || "text/plain"),
              role: f.role === "official" ? "official" : "theory",
              sizeBytes: Number(f.sizeBytes) || 0,
              chunkCount: chunks.length,
              coveredChunkCount: 0,
              styleSummary: String(f.styleSummary || ""),
            },
            chunks
          );
        }

        for (const h of b.examHistory || []) {
          await createExamHistory(user.uid, createdSubj.id, {
            dateLabel: String(h.dateLabel || ""),
            score10: Number(h.score10) || 0,
            okCount: Number(h.okCount) || 0,
            partialCount: Number(h.partialCount) || 0,
            badCount: Number(h.badCount) || 0,
            blankCount: Number(h.blankCount) || 0,
            totalCount: Number(h.totalCount) || 0,
            timeLabel: String(h.timeLabel || "—"),
            varietyLabel: String(h.varietyLabel || "—"),
            multiCriterion: String(h.multiCriterion || "—"),
          });
        }
      }

      // Solo borrar asignaturas anteriores después de confirmar que la importación terminó bien
      if (importMode === "replace" && createdSubjects.length > 0) {
        const failedDeletes: string[] = [];
        for (const existing of previousSubjects) {
          try {
            await deleteSubjectDeep(user.uid, existing.id);
            await deleteFiguresBySubject(user.uid, existing.id).catch(() => {});
          } catch {
            failedDeletes.push(existing.name);
          }
        }
        if (failedDeletes.length > 0) {
          notify(
            tr(
              `Copia importada, pero no se pudieron borrar: ${failedDeletes.join(", ")}.`,
              `Backup imported, but could not delete: ${failedDeletes.join(", ")}.`
            ),
            "warn"
          );
        }
      }

      bundleCacheRef.current.clear();
      clearAllChunkCaches();
      clearStructureAnalysisCache();
      const freshSubjects = await fetchSubjects(user.uid);
      setSubjects(freshSubjects);
      const target =
        createdSubjects[0] || freshSubjects[0] || null;
      if (target) {
        setActiveSubjectId(target.id);
        await updateUserActiveSubject(user.uid, target.id);
        await loadSubjectData(user.uid, target, true);
      }
      setSession(null);
      setSummary(null);
      notify(
        importMode === "replace"
          ? tr(
              "Copia importada reemplazando los datos anteriores.",
              "Backup imported, replacing previous data."
            )
          : tr(
              `Copia fusionada: ${createdSubjects.length} asignatura(s) añadida(s).`,
              `Backup merged: ${createdSubjects.length} subject(s) added.`
            ),
        "ok"
      );
    } catch (err) {
      notify(formatReadableFirestoreError(err), "bad");
    } finally {
      setDataLoading(false);
    }
  };

  // =========================================================================
  // Render
  // =========================================================================

  if (!authReady) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[var(--bg)] text-[var(--text)]">
        <Loader2 className="h-7 w-7 animate-spin text-[var(--primary)]" />
      </div>
    );
  }

  if (!user) {
    return (
      <LoginScreen
        loading={authLoading}
        error={authError}
        onSignIn={handleGoogleSignIn}
      />
    );
  }

  const subtabs: Array<{ id: SubjectsSubtab; label: string; badge?: number }> = [
    { id: "structure", label: tr("Estructura", "Structure") },
    { id: "files", label: tr("Archivos e IA", "Files & AI") },
    { id: "bank", label: tr("Banco", "Bank"), badge: unclassifiedCount },
    { id: "coverage", label: tr("Progreso", "Progress") },
  ];

  const handleChangeTab = (tab: MainTab) => {
    setActiveTab(tab);
    if (tab !== "quiz") {
      setSummary(null);
    }
  };

  return (
    <>
      <AppShell
        activeTab={activeTab}
        onChangeTab={handleChangeTab}
        subjects={subjects}
        activeSubject={activeSubject}
        onSelectSubject={handleSelectSubject}
        questionCount={bundle?.questions.length ?? 0}
        unclassifiedCount={unclassifiedCount}
        themeMode={themeMode}
        onToggleTheme={handleToggleTheme}
      >
        {!isOnline && (
          <div
            role="status"
            className="mb-4 flex items-center gap-2.5 rounded-2xl border border-[var(--accent-amber)]/60 bg-[var(--accent-amber)]/10 px-4 py-3 text-xs font-semibold text-[var(--accent-amber)] sm:text-sm"
          >
            <WifiOff className="h-4 w-4 shrink-0" />
            <span>
              {tr(
                "Sin conexión a internet. Los cambios y análisis con IA se reanudarán cuando vuelvas a estar conectado.",
                "No internet connection. Changes and AI analysis will resume when you're back online."
              )}
            </span>
          </div>
        )}

        {statsSaveError && pendingStatsRef.current && (
          <div
            role="alert"
            className="mb-4 flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[var(--accent-amber)] bg-[var(--accent-amber)]/10 p-3.5 text-xs text-[var(--accent-amber)]"
          >
            <span className="flex-1">
              {tr(
                `Tus resultados se muestran abajo, pero no se guardaron en la nube: ${statsSaveError}`,
                `Your results are shown below, but could not be saved to the cloud: ${statsSaveError}`
              )}
            </span>
            <button
              type="button"
              onClick={() => void pendingStatsRef.current?.()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--accent-amber)]/60 bg-[var(--surface)] px-3 py-1.5 text-xs font-bold text-[var(--text)]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{tr("Reintentar guardado", "Retry save")}</span>
            </button>
          </div>
        )}

        {bundle?.truncated && (
          <div className="mb-4 rounded-2xl border border-[var(--accent-amber)]/40 bg-[var(--accent-amber)]/10 px-4 py-2.5 text-xs text-[var(--accent-amber)]">
            {tr(
              "Esta asignatura tiene muchos registros: se muestran los primeros ",
              "This subject has many records: showing the first "
            )}
            {[
              bundle.truncated.questions ? tr("600 preguntas", "600 questions") : null,
              bundle.truncated.sourceFiles ? tr("100 archivos", "100 files") : null,
              bundle.truncated.examHistory
                ? tr("100 exámenes en historial", "100 exams in history")
                : null,
            ]
              .filter(Boolean)
              .join(", ")}.
          </div>
        )}

        {loadError && (
          <div
            role="alert"
            className="mb-4 flex items-start gap-2.5 rounded-2xl border border-[var(--accent-bad)] bg-[var(--accent-bad)]/10 p-4 text-sm text-[var(--accent-bad)]"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="flex-1">
              <p className="font-semibold">{tr("Error de sincronización", "Sync error")}</p>
              <p className="mt-0.5 text-xs opacity-90">{loadError}</p>
            </div>
            {activeSubject && (
              <button
                type="button"
                onClick={() => void loadSubjectData(user.uid, activeSubject, true)}
                className="rounded-lg border border-[var(--accent-bad)]/40 px-2.5 py-1 text-xs font-semibold hover:bg-[var(--accent-bad)]/15"
              >
                {tr("Reintentar", "Retry")}
              </button>
            )}
          </div>
        )}

        {dataLoading && !bundle ? (
          <div className="flex min-h-[45vh] flex-col items-center justify-center gap-3 text-[var(--text-muted)]">
            <Loader2 className="h-6 w-6 animate-spin text-[var(--primary)]" />
            <span className="text-sm">{tr("Cargando tus asignaturas…", "Loading your subjects…")}</span>
          </div>
        ) : activeTab === "quiz" ? (
          session && bundle ? (
            <ActiveSessionView
              session={session}
              blocks={bundle.blocks}
              topics={bundle.topics}
              hasProceduralBank={bundle.subject.hasProceduralBank}
              defaultOptsCount={bundle.subject.defaultOptsCount}
              streak={bundle.subject.streak}
              onSelectOption={handleSelectOption}
              onConfirmStudy={handleConfirmStudy}
              onBlank={handleBlank}
              onRetryStudy={handleRetryStudy}
              onToggleFlag={handleToggleFlag}
              onToggleMastered={() => void handleToggleMastered()}
              onRegenProcedural={handleRegenProcedural}
              onJump={(i) =>
                setSession((prev) => (prev ? { ...prev, index: i } : prev))
              }
              onPrev={() =>
                setSession((prev) =>
                  prev && prev.index > 0
                    ? { ...prev, index: prev.index - 1 }
                    : prev
                )
              }
              onNext={handleNext}
              onFinish={() => void requestFinishSession()}
              onQuit={() => void handleQuitSession()}
            />
          ) : summary && bundle ? (
            <ResultsView
              summary={summary}
              blocks={bundle.blocks}
              topics={bundle.topics}
              passScore={bundle.subject.passScore}
              onPracticeTopic={handlePracticeTopic}
              onRetryWrong={handleRetryWrong}
              onNewExam={() => {
                setSummary(null);
                setActiveTab("quiz");
              }}
              onHome={() => {
                setSummary(null);
                setActiveTab("quiz");
              }}
            />
          ) : bundle ? (
            <QuizConfigView
              subject={bundle.subject}
              blocks={bundle.blocks}
              topics={bundle.topics}
              questions={bundle.questions}
              examHistory={bundle.examHistory}
              onStart={(req) => void launchSession(req)}
              onClearHistory={() => void handleClearHistory()}
              onGoToFiles={() => {
                setSubjectsSubtab("files");
                setActiveTab("subjects");
              }}
              onNotify={notify}
            />
          ) : null
        ) : activeTab === "subjects" && bundle ? (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-xl font-bold tracking-tight sm:text-2xl">
                  {bundle.subject.name}
                </h1>
                {bundle.subject.desc && (
                  <p className="mt-0.5 text-sm text-[var(--text-muted)]">
                    {bundle.subject.desc}
                  </p>
                )}
              </div>
            </div>

            <div
              className="flex gap-1.5 overflow-x-auto border-b border-[var(--border)] pb-2"
              role="tablist"
              aria-label={tr("Secciones de la asignatura", "Subject sections")}
            >
              {subtabs.map((st) => {
                const active = subjectsSubtab === st.id;
                return (
                  <button
                    key={st.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setSubjectsSubtab(st.id)}
                    className={`inline-flex min-h-[40px] shrink-0 items-center gap-2 rounded-xl px-3.5 text-sm font-semibold transition-colors whitespace-nowrap ${
                      active
                        ? "bg-[var(--primary)] text-white"
                        : "text-[var(--text-muted)] hover:bg-[var(--surface2)] hover:text-[var(--text)]"
                    }`}
                  >
                    <span>{st.label}</span>
                    {st.badge !== undefined && st.badge > 0 && (
                      <span
                        className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums ${
                          active
                            ? "bg-white/20 text-white"
                            : "bg-[var(--accent-amber)]/15 text-[var(--accent-amber)]"
                        }`}
                      >
                        {st.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {subjectsSubtab === "structure" && (
              <SubjectsStructureTab
                subjects={subjects}
                activeSubject={bundle.subject}
                blocks={bundle.blocks}
                topics={bundle.topics}
                questions={bundle.questions}
                onActivateSubject={(id) => void handleSelectSubject(id)}
                onCreateSubject={handleCreateSubject}
                onUpdateSubject={handleUpdateSubject}
                onDuplicateSubject={handleDuplicateSubject}
                onDeleteSubject={handleDeleteSubject}
                onAddBlock={handleAddBlock}
                onUpdateBlock={handleUpdateBlock}
                onReorderBlocks={handleReorderBlocks}
                onDeleteBlock={handleDeleteBlock}
                onAddTopic={handleAddTopic}
                onRenameTopic={handleRenameTopic}
                onMoveTopic={handleMoveTopic}
                onMergeTopic={handleMergeTopic}
                onDeleteTopic={handleDeleteTopic}
                askDialog={askDialog}
              />
            )}

            {subjectsSubtab === "files" && (
              <SubjectsFilesTab
                uid={user.uid}
                subject={bundle.subject}
                blocks={bundle.blocks}
                topics={bundle.topics}
                questions={bundle.questions}
                sourceFiles={bundle.sourceFiles}
                figures={figures}
                onRefreshFigures={refreshFigures}
                onUpdateFigure={handleUpdateFigure}
                onDeleteFigure={handleDeleteFigure}
                onSaveSourceFile={handleSaveSourceFile}
                onUpdateSourceFile={handleUpdateSourceFile}
                onDeleteSourceFile={handleDeleteSourceFile}
                onLoadFileChunks={handleLoadFileChunks}
                onMarkChunksUsed={handleMarkChunksUsed}
                onApplyDetectedTree={handleApplyDetectedTree}
                onSaveQuestions={handleSaveQuestionsBatch}
                onGoToQuiz={() => {
                  setSummary(null);
                  setActiveTab("quiz");
                }}
                onNotify={notify}
              />
            )}

            {subjectsSubtab === "bank" && (
              <SubjectsBankTab
                blocks={bundle.blocks}
                topics={bundle.topics}
                questions={bundle.questions}
                figures={figures}
                onCreateQuestion={handleCreateQuestion}
                onUpdateQuestion={handleUpdateQuestion}
                onDeleteQuestion={handleDeleteQuestion}
                askDialog={askDialog}
              />
            )}

            {subjectsSubtab === "coverage" && (
              <SubjectsCoverageTab
                blocks={bundle.blocks}
                topics={bundle.topics}
                questions={bundle.questions}
                sourceFiles={bundle.sourceFiles}
                onResetSeen={handleResetSeen}
                onResetMastered={handleResetMastered}
              />
            )}
          </div>
        ) : (
          <AccountSettingsView
            user={user}
            themeMode={themeMode}
            activeSubject={activeSubject}
            onToggleTheme={() => void handleToggleTheme()}
            onSignOut={() => void handleSignOut()}
            onSaveSubjectDefaults={handleUpdateSubject}
            onExportJson={handleExportJson}
            onImportJson={handleImportJson}
          />
        )}
      </AppShell>

      <ConfirmDialog config={dialogConfig} onResolve={handleDialogResolve} />

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-20 left-1/2 z-50 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-sm shadow-lg lg:bottom-5 lg:left-auto lg:right-5 lg:translate-x-0 ${
            toast.tone === "bad"
              ? "border-[var(--accent-bad)] bg-[var(--surface)] text-[var(--accent-bad)]"
              : toast.tone === "ok"
                ? "border-[var(--accent-ok)] bg-[var(--surface)] text-[var(--accent-ok)]"
                : toast.tone === "warn"
                  ? "border-[var(--accent-amber)] bg-[var(--surface)] text-[var(--accent-amber)]"
                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
          }`}
        >
          {toast.tone === "bad" ? (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          ) : toast.tone === "ok" ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <Info className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          <span className="flex-1 text-xs leading-relaxed text-[var(--text)]">
            {toast.message}
          </span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text)]"
            aria-label={tr("Cerrar aviso", "Dismiss notification")}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </>
  );
}
