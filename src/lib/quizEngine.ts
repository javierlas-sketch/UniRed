import {
  normalizeChartSpec,
  normalizeTableSpec,
  serializeVisualSpec,
  type VisualFigureKind,
  type VisualFigureRole,
} from "./visualTypes";
import type {
  Block,
  CandidateQuestion,
  ConfidenceLevel,
  MultiCriterion,
  OriginFilter,
  PartialFloor,
  Question,
  QuestionOrigin,
  QuestionType,
  ScopeSelection,
  ScoreResult,
  SourceFile,
  Topic,
} from "../types";

export const MAX_CHUNK_CONTENT_LEN = 12000;

export const FIXED_OPT_RE =
  /(las\s+dos|las\s+3|las\s+tres|todas\s+las|todas\s+salvo|todas\s+excepto|ninguna\s+de\s+las|ninguna\s+de\s+ellas|ambas\s+(son|anteriores|respuestas|opciones)|ninguna\s+es\s+v[áa]lida|ninguna\s+es\s+correcta|ninguna\s+de\s+las\s+anteriores\s+respuestas|todas\s+son\s+correctas|todas\s+son\s+ciertas|todas\s+son\s+verdaderas|todas\s+son\s+falsas|todas\s+anteriores|todas\s+las\s+respuestas|solo\s+la\s+(primera|segunda|tercera|cuarta|anterior|opci[óo]n|respuesta)|[úu]nicamente\s+la\s+(primera|segunda|tercera|cuarta|anterior|opci[óo]n|respuesta)|(la\s+)?(primera|segunda|tercera|cuarta)\s+y\s+(la\s+)?(primera|segunda|tercera|cuarta)|all\s+of\s+the\s+above|none\s+of\s+the\s+above|both\s+(a\s+and\s+b|answers|options|are\s+correct)|all\s+(answers|options)\s+are\s+(correct|true|false)|none\s+(is|are)\s+(correct|valid)|only\s+(option\s+)?[a-f]\b|\b[a-f]\s+and\s+[a-f]\s+(are\s+)?(correct|true|false)|\b[a-f]\s*\)\s*(,|y|e|and)\s*[a-f]\s*\)|\b(las\s+)?(opciones|respuestas)\s+[a-f]\s*(,|y|e)\s*[a-f]\b|^\s*[a-f]\s*\)\s*y\s*[a-f]\s*\)?\b|^\s*[a-f]\s+y\s+[a-f]\s*(son|es)?\s*(correct|verdader|fals|v[áa]lid|ciert|ciertas)?\s*\.?$|^\s*[a-f]\s*,\s*[a-f]\s+y\s+[a-f]\b|\b[a-f]\s+y\s+[a-f]\s+son\s+(correct|verdader|fals|v[áa]lid|ciert)|\b[a-f]\s*\)\s+es\s+correct|\b[a-f]\s*\)\s+no\s+es\s+correct|\b(solo|únicamente|unicamente)\s+(la\s+)?[a-f]\s*\)?\b|\b(ninguna|todas)\s+son\s+(v[áa]lidas|correctas|falsas|verdaderas)\b|\b(ninguna|todas)\s+es\s+correcta\b)/i;

const ES_STOPWORDS = new Set([
  "el", "la", "los", "las", "un", "una", "unos", "unas", "de", "del", "al",
  "a", "en", "con", "por", "para", "sobre", "entre", "hasta", "desde",
  "como", "que", "cual", "cuales", "cuanto", "cuantos", "cuanta", "cuantas",
  "donde", "cuando", "se", "su", "sus", "le", "les", "lo", "es", "son", "fue",
  "era", "ser", "esta", "estan", "este", "estos", "estas", "ese", "esa", "esos",
  "esas", "aquel", "y", "o", "u", "pero", "mas", "sino", "ya",
  "muy", "menos", "todo", "toda", "todos", "todas", "otro", "otra", "otros",
  "otras", "cada", "mismo", "misma", "siguiente", "siguientes", "afirmacion",
  "correcta", "incorrecta", "falsa", "verdadera", "indica", "senala", "segun",
  "respecto", "puede", "debe", "hacer", "cuyo", "cuya", "hay", "tiene",
  "tambien", "porque", "hacia",
  // Common English stopwords for English PDFs
  "the", "an", "of", "to", "in", "for", "on", "with", "at", "by", "from",
  "as", "is", "are", "was", "were", "be", "been", "being", "that", "this",
  "these", "those", "which", "what", "who", "whom", "where", "when", "why",
  "how", "and", "or", "but", "if", "then", "than", "so", "it", "its", "their",
  "there", "can", "could", "should", "would", "may", "might", "must", "will",
  "following", "statement", "statements", "correct", "incorrect", "true", "false",
  "according", "regarding", "about", "into", "over", "under", "between", "does",
]);

const CRITICAL_SHORT_TOKENS = new Set([
  "no", "ni", "si", "sin", "not",
  "i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x",
  "xi", "xii", "xiii", "xiv", "xv", "xvi", "xvii", "xviii", "xix", "xx",
]);

const NEGATION_RE =
  /\b(no|ni|nunca|jamas|tampoco|ningun|ninguna|ninguno|sin|excepto|salvo|incorrecta|incorrecto|falsa|falso|excepcion|carece|prohibid[oa]|no es|no son|no puede|no podra|no podran|no corresponde|no procede|not|never|none|neither|nor|without|except|incorrect|false|cannot|lacks|forbidden)\b/;

const LEGAL_REF_RE =
  /\b(?:art(?:iculo)?|titulo|capitulo|seccion|disposicion|ley)\s+([0-9]+|[ivxlcdm]+)\b/g;

function extractLegalRefs(normalized: string): string {
  const refs: string[] = [];
  for (const m of normalized.matchAll(LEGAL_REF_RE)) {
    refs.push(m[0].replace(/\s+/g, "_"));
  }
  return Array.from(new Set(refs)).sort().join("|");
}

function hasNegationPolarity(normalized: string): boolean {
  return NEGATION_RE.test(normalized);
}

export function randInt(a: number, b: number): number {
  return Math.floor(Math.random() * (b - a + 1)) + a;
}

export function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function shuffle<T>(arr: readonly T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function modPow(base: number, exp: number, mod: number): number {
  let b = BigInt(base) % BigInt(mod);
  let e = BigInt(exp);
  const m = BigInt(mod);
  let r = 1n;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % m;
    e >>= 1n;
    b = (b * b) % m;
  }
  return Number(r);
}

export function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 7)}`;
}

export function normText(s: string): string {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenize(s: string): string[] {
  return normText(s)
    .split(" ")
    .filter(
      (w) =>
        w.length > 0 &&
        (CRITICAL_SHORT_TOKENS.has(w) ||
          /\d/.test(w) ||
          (w.length > 2 && !ES_STOPWORDS.has(w)))
    );
}

export function jaccardSimilarity(textA: string, textB: string): number {
  const a = new Set(tokenize(textA));
  const b = new Set(tokenize(textB));
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  const union = a.size + b.size - inter;
  return union ? inter / union : 0;
}

export function findDuplicateReason(
  candidate: { prompt: string; concept?: string },
  existing: Array<{ prompt: string; concept?: string }>,
  threshold = 0.55
): string | null {
  const candNorm = normText(candidate.prompt);
  const candConcept = normText(candidate.concept || "");
  const candNeg = hasNegationPolarity(candNorm);
  const candRefs = extractLegalRefs(candNorm);
  for (const ex of existing) {
    const exNorm = normText(ex.prompt);
    // Evita marcar como duplicadas preguntas con polaridad opuesta (ej. "es" vs "NO es")
    if (candNeg !== hasNegationPolarity(exNorm)) continue;
    // Evita marcar como duplicadas preguntas sobre artículos/títulos distintos
    const exRefs = extractLegalRefs(exNorm);
    if (candRefs && exRefs && candRefs !== exRefs) continue;

    const sim = jaccardSimilarity(candidate.prompt, ex.prompt);
    if (sim >= threshold) {
      return `Enunciado muy similar (${Math.round(sim * 100)}%) a: «${ex.prompt.slice(0, 72)}…»`;
    }
    if (
      candConcept.length >= 6 &&
      normText(ex.concept || "") === candConcept &&
      sim >= 0.35
    ) {
      return `Mismo concepto «${candidate.concept}» y redacción parecida (${Math.round(
        sim * 100
      )}%).`;
    }
  }
  return null;
}

// Para preguntas oficiales solo se consideran duplicadas si son 100% idénticas (incluyendo datos/cifras y opciones)
export function findExactDuplicateReason(
  candidate: { prompt: string; options?: string[] },
  existing: Array<{ prompt: string; options?: string[] }>
): string | null {
  const candPrompt = normText(candidate.prompt);
  if (!candPrompt) return null;
  const candOpts = (candidate.options || [])
    .map((o) => normText(o))
    .filter(Boolean)
    .sort()
    .join("|");
  for (const ex of existing) {
    if (normText(ex.prompt) !== candPrompt) continue;
    const exOpts = (ex.options || [])
      .map((o) => normText(o))
      .filter(Boolean)
      .sort()
      .join("|");
    if (!candOpts || !exOpts || candOpts === exOpts) {
      return `Duplicada exacta (100%) de: «${ex.prompt.slice(0, 72)}…»`;
    }
  }
  return null;
}

export function normalizeFileNameKey(name: string): string {
  const withoutExt = String(name || "").replace(/\.pdf$/i, "");
  const withoutCopySuffix = withoutExt
    .replace(/\s*\(\d+\)\s*$/g, "")
    .replace(/[\s_-]+(copia|copy)$/i, "");
  return normText(withoutCopySuffix);
}

export function findDuplicateSourceFile<
  T extends { name: string; sizeBytes: number }
>(
  name: string,
  sizeBytes: number,
  existing: T[]
): { file: T; reason: "same_name" | "same_copy_and_size" } | null {
  const exactNorm = normText(name);
  const baseKey = normalizeFileNameKey(name);
  for (const f of existing) {
    if (normText(f.name) === exactNorm) {
      return { file: f, reason: "same_name" };
    }
    if (
      sizeBytes > 0 &&
      f.sizeBytes === sizeBytes &&
      baseKey &&
      normalizeFileNameKey(f.name) === baseKey
    ) {
      return { file: f, reason: "same_copy_and_size" };
    }
  }
  return null;
}

export function formatPenalty(pen: number, lang: "es" | "en" = "es"): string {
  const p = Number(pen) || 0;
  if (p === 0) return "0";
  if (Math.abs(p - 1 / 3) < 0.005) return "−1/3";
  if (Math.abs(p - 0.25) < 0.005) return "−1/4";
  if (Math.abs(p - 0.5) < 0.005) return "−1/2";
  if (Math.abs(p - 1) < 0.005) return "−1";
  const dec = p.toFixed(2);
  return `−${lang === "en" ? dec : dec.replace(".", ",")}`;
}

export function formatScoreSigned(v: number, lang: "es" | "en" = "es"): string {
  const n = Number(v) || 0;
  if (Math.abs(n) < 0.001) return lang === "en" ? "0.00" : "0,00";
  const dec = n.toFixed(2);
  return `${n > 0 ? "+" : ""}${lang === "en" ? dec : dec.replace(".", ",")}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(2)} MB`;
}

// =========================================================================
// 3 generadores procedurales solicitados: tcp-mss, frag-ipv4-conteo, sec-dh-clave
// =========================================================================

export interface ProceduralFamily {
  id: "tcp-mss" | "frag-ipv4-conteo" | "sec-dh-clave";
  blockId: string;
  topicId: string;
  label: string;
  generate: () => Question;
}

function buildUniqueFourOpts(correct: string, fakes: string[]) {
  const set = new Set([correct]);
  for (const f of fakes) {
    if (set.size < 4 && f) set.add(f);
  }
  let g = 1;
  while (set.size < 4) set.add(`${correct} (${g++})`);
  const arr = shuffle(Array.from(set));
  return { options: arr, correctIndices: [arr.indexOf(correct)] };
}

export const PROCEDURAL_GENERATORS: ProceduralFamily[] = [
  {
    id: "tcp-mss",
    blockId: "redes_b1",
    topicId: "redes_t_app_tcp",
    label: "TCP negociación MSS",
    generate() {
      const a = randInt(45, 75) * 20;
      let b = randInt(45, 75) * 20;
      while (b === a) b = randInt(45, 75) * 20;
      const mn = Math.min(a, b);
      const mx = Math.max(a, b);
      const { options, correctIndices } = buildUniqueFourOpts(
        `Ambos envían datos con MSS de ${mn} bytes`,
        [
          `Ambos envían datos con MSS de ${mx} bytes`,
          `A envía con ${mx} B y B con ${mn} B`,
          `A envía con ${a} B y B con ${b} B`,
        ]
      );
      return {
        id: `PR-MSS-${a}-${b}-${randInt(1, 999)}`,
        type: "single",
        origin: "variant",
        isProcedural: true,
        blockId: "redes_b1",
        topicId: "redes_t_app_tcp",
        family: "tcp-mss",
        concept: "TCP negociación MSS",
        classificationConfidence: "high",
        sourceSection: "Generador procedural · tcp-mss",
        sourceQuote: "En la negociación SYN se adopta el mínimo común.",
        prompt: `En el establecimiento TCP, A anuncia MSS=${a} B y B anuncia MSS=${b} B. ¿Cuál es la afirmación correcta según el criterio de examen?`,
        visualText: `A -> SYN (MSS=${a} B)\nB -> SYN+ACK (MSS=${b} B)`,
        options,
        correctIndices,
        explanation: `Se adopta el mínimo común: min(${a}, ${b}) = ${mn} bytes.`,
        seenCount: 0,
        correctCount: 0,
        wrongCount: 0,
        partialCount: 0,
        lastSeenMs: 0,
        mastered: false,
      };
    },
  },
  {
    id: "frag-ipv4-conteo",
    blockId: "redes_b2",
    topicId: "redes_t_ipv4_frag",
    label: "Frag. IPv4 conteo",
    generate() {
      const f = randInt(3, 12);
      const d = randInt(2500, 9500);
      const totalRecv = d + 20 * (f - 1);
      const { options, correctIndices } = buildUniqueFourOpts(String(f), [
        String(f - 1),
        String(f + 1),
        String(f + 2),
      ]);
      return {
        id: `PR-F4C-${d}-${f}-${randInt(1, 999)}`,
        type: "single",
        origin: "variant",
        isProcedural: true,
        blockId: "redes_b2",
        topicId: "redes_t_ipv4_frag",
        family: "frag-ipv4-conteo",
        concept: "Fragmentación IPv4 conteo",
        classificationConfidence: "high",
        sourceSection: "Generador procedural · frag-ipv4-conteo",
        sourceQuote: "Cada fragmento adicional suma 20 B de cabecera IPv4.",
        prompt: `Un datagrama IPv4 de ${d} B (sin opciones) se fragmenta y el destino recibe ${totalRecv} B en total. ¿Cuántos fragmentos recibió?`,
        visualText: "",
        options,
        correctIndices,
        explanation: `(${totalRecv} − ${d}) / 20 + 1 = ${f} fragmentos.`,
        seenCount: 0,
        correctCount: 0,
        wrongCount: 0,
        partialCount: 0,
        lastSeenMs: 0,
        mastered: false,
      };
    },
  },
  {
    id: "sec-dh-clave",
    blockId: "redes_b3",
    topicId: "redes_t_sec_ipsec",
    label: "Diffie-Hellman clave",
    generate() {
      const p = pick([11, 13, 17, 19, 23]);
      const g = pick([2, 3, 5]);
      const a = randInt(2, 9);
      const b = randInt(2, 9);
      const x = modPow(g, a, p);
      const y = modPow(g, b, p);
      const ks = modPow(y, a, p);
      const fakes: string[] = [];
      for (let k = 1; fakes.length < 3; k++) {
        const cand = String((ks + k * 2) % p);
        if (cand !== String(ks) && !fakes.includes(cand)) fakes.push(cand);
      }
      const { options, correctIndices } = buildUniqueFourOpts(String(ks), fakes);
      return {
        id: `PR-DH-${p}-${g}-${a}-${b}-${randInt(1, 999)}`,
        type: "single",
        origin: "variant",
        isProcedural: true,
        blockId: "redes_b3",
        topicId: "redes_t_sec_ipsec",
        family: "sec-dh-clave",
        concept: "Diffie-Hellman clave",
        classificationConfidence: "high",
        sourceSection: "Generador procedural · sec-dh-clave",
        sourceQuote: "K_s = Y^a mod p = X^b mod p.",
        prompt: `Diffie-Hellman: p=${p}, g=${g}. Alice elige a=${a} (envía X=${x}) y Bob elige b=${b} (envía Y=${y}). ¿Cuál es la clave secreta compartida K_s?`,
        visualText: `Públicos: p=${p}, g=${g}\nAlice: a=${a} -> X=${x}\nBob: b=${b} -> Y=${y}`,
        options,
        correctIndices,
        explanation: `K_s = Y^a mod p = ${y}^${a} mod ${p} = ${ks}.`,
        seenCount: 0,
        correctCount: 0,
        wrongCount: 0,
        partialCount: 0,
        lastSeenMs: 0,
        mastered: false,
      };
    },
  },
];

export function getProceduralByFamily(
  hasProceduralBank: boolean,
  family: string
): ProceduralFamily | null {
  if (!hasProceduralBank) return null;
  return PROCEDURAL_GENERATORS.find((f) => f.id === family) || null;
}

// =========================================================================
// Barajado seguro, EV y puntuación
// =========================================================================

export function shuffleQuestionForSession(q: Question): Question {
  const options = [...q.options];
  const correctIndices = [...q.correctIndices].sort((a, b) => a - b);
  if (q.type === "tf") {
    const isFalse = correctIndices[0] === 1;
    const isEnglishTf =
      /^true$/i.test(String(options[0] || "").trim()) &&
      /^false$/i.test(String(options[1] || "").trim());
    return {
      ...q,
      options: isEnglishTf ? ["True", "False"] : ["Verdadero", "Falso"],
      correctIndices: [isFalse ? 1 : 0],
    };
  }
  if (options.some((o) => FIXED_OPT_RE.test(o))) {
    return { ...q, options, correctIndices };
  }
  const order = shuffle(options.map((_, i) => i));
  const newOptions = order.map((oldIdx) => options[oldIdx]);
  const oldSet = new Set(correctIndices);
  const newCorrect: number[] = [];
  order.forEach((oldIdx, newIdx) => {
    if (oldSet.has(oldIdx)) newCorrect.push(newIdx);
  });
  return { ...q, options: newOptions, correctIndices: newCorrect };
}

export function scoreQuestion(
  q: Question,
  selectedIndices: number[],
  penalty: number,
  multiCriterion: MultiCriterion | null,
  partialFloor: PartialFloor = "zero"
): ScoreResult {
  const p = Math.max(0, Number(penalty) || 0);
  if (!selectedIndices || selectedIndices.length === 0) {
    return { status: "blank", score: 0, maxScore: 1, label: "En blanco" };
  }

  const correctSet = new Set(q.correctIndices);
  const selSet = new Set(selectedIndices);

  if (q.type === "multi") {
    const k = Math.max(1, correctSet.size);
    let hits = 0;
    let wrong = 0;
    for (const idx of selSet) {
      if (correctSet.has(idx)) hits++;
      else wrong++;
    }
    const exact = hits === correctSet.size && wrong === 0;
    if (multiCriterion === "partial") {
      const raw = (hits - wrong) / k;
      const floor = partialFloor === "penalty" ? -p : 0;
      const score = Number(Math.min(1, Math.max(floor, raw)).toFixed(4));
      const status = exact ? "ok" : score > 0 ? "partial" : "bad";
      const label = exact
        ? "Correcta"
        : score > 0
          ? `Parcial (${hits}/${k} aciertos, ${wrong} error${wrong === 1 ? "" : "es"})`
          : `Incorrecta (${hits}/${k} aciertos, ${wrong} error${wrong === 1 ? "" : "es"})`;
      return { status, score, maxScore: 1, label };
    }
    return exact
      ? { status: "ok", score: 1, maxScore: 1, label: "Correcta" }
      : {
          status: "bad",
          score: -p,
          maxScore: 1,
          label: "Incorrecta (todo o nada)",
        };
  }

  const ok = selSet.size === 1 && correctSet.has(selectedIndices[0]);
  return ok
    ? { status: "ok", score: 1, maxScore: 1, label: "Correcta" }
    : { status: "bad", score: -p, maxScore: 1, label: "Incorrecta" };
}

export function formatScoreResultLabel(
  result: ScoreResult,
  lang: "es" | "en" = "es"
): string {
  if (lang !== "en") return result.label;
  if (result.status === "blank") return "Blank";
  if (result.status === "ok") return "Correct";
  if (result.label.includes("todo o nada")) return "Incorrect (all or nothing)";
  const match = result.label.match(/\((\d+)\/(\d+)\s+aciertos,\s+(\d+)\s+error/);
  if (match) {
    const [, hits, k, wrong] = match;
    const prefix = result.status === "partial" ? "Partial" : "Incorrect";
    return `${prefix} (${hits}/${k} right, ${wrong} wrong)`;
  }
  return result.status === "partial" ? "Partial" : "Incorrect";
}

export function buildEvLines(
  types: QuestionType[],
  penalty: number,
  optsCount: number,
  multiCriterion: MultiCriterion | null,
  partialFloor: PartialFloor,
  lang: "es" | "en" = "es"
): string[] {
  const p = Math.max(0, Number(penalty) || 0);
  const lines: string[] = [];
  const isEn = lang === "en";

  const singleLine = (label: string, n: number) => {
    if (p === 0) {
      return isEn
        ? `${label} (${n} opt., no penalty): always worth guessing (random EV = +${(
            1 / n
          ).toFixed(2)}).`
        : `${label} (${n} op., sin penalización): conviene arriesgar siempre (EV azar = +${(
            1 / n
          ).toFixed(2)}).`;
    }
    const ev = (1 - (n - 1) * p) / n;
    const pStar = (p / (1 + p)) * 100;
    const verdict = isEn
      ? ev > 0.005
        ? "worth guessing"
        : ev < -0.005
          ? "losing on average"
          : "neutral"
      : ev > 0.005
        ? "compensa arriesgar"
        : ev < -0.005
          ? "al azar pierdes"
          : "neutro";
    return isEn
      ? `${label} (${n} opt., ${formatPenalty(p, lang)}): random EV = ${
          ev >= 0 ? "+" : ""
        }${ev.toFixed(2)} (${verdict}). Confidence threshold: ${pStar.toFixed(0)}%.`
      : `${label} (${n} op., ${formatPenalty(p, lang)}): EV azar = ${
          ev >= 0 ? "+" : ""
        }${ev.toFixed(2)} (${verdict}). Umbral confianza: ${pStar.toFixed(0)}%.`;
  };

  if (types.includes("single")) {
    lines.push(singleLine(isEn ? "Single" : "Única", Math.max(2, optsCount || 4)));
  }
  if (types.includes("tf")) {
    lines.push(singleLine(isEn ? "T/F" : "V/F", 2));
  }
  if (types.includes("multi")) {
    if (!multiCriterion) {
      lines.push(
        isEn
          ? "Multiple: choose a required grading rule (All or nothing or Proportional partial)."
          : "Múltiple: elige criterio obligatorio (Todo o nada o Parcial proporcional)."
      );
    } else if (multiCriterion === "all_or_nothing") {
      lines.push(
        isEn
          ? `Multiple (All or nothing): +1 only for exact set; any other attempt scores ${formatPenalty(
              p,
              lang
            )}.`
          : `Múltiple (Todo o nada): +1 solo con el conjunto exacto; otro intento puntúa ${formatPenalty(
              p,
              lang
            )}.`
      );
    } else {
      const fl = partialFloor === "penalty" ? formatPenalty(p, lang) : "0";
      lines.push(
        isEn
          ? `Multiple (Proportional partial): +1/k per right choice and −1/k per wrong choice (floor ${fl}).`
          : `Múltiple (Parcial proporcional): +1/k por acierto y −1/k por error marcado (suelo ${fl}).`
      );
    }
  }
  return lines;
}

// =========================================================================
// Alcance, disponibilidad y construcción anti-repetición de sesiones
// =========================================================================

export function isQuestionUnclassified(
  q: Question,
  blocks: Block[],
  topics: Topic[]
): boolean {
  const hasBlock = Boolean(q.blockId) && blocks.some((b) => b.id === q.blockId);
  if (!hasBlock) return true;
  if (q.classificationConfidence === "low") return true;
  if (
    q.topicId &&
    q.topicId !== "unclassified" &&
    !topics.some((t) => t.id === q.topicId)
  ) {
    return true;
  }
  return false;
}

export function isInScope(
  item: { blockId: string; topicId: string },
  scope: ScopeSelection
): boolean {
  if (!scope || scope.mode === "all") return true;
  if (scope.mode === "block") return item.blockId === scope.blockId;
  if (scope.mode === "topic") return item.topicId === scope.topicId;
  const bSet = new Set(scope.blockIds || []);
  const tSet = new Set(scope.topicIds || []);
  if (bSet.size === 0 && tSet.size === 0) return false;
  return tSet.has(item.topicId) || (!item.topicId && bSet.has(item.blockId)) || bSet.has(item.blockId);
}

export function getScopedPools(
  questions: Question[],
  hasProceduralBank: boolean,
  scope: ScopeSelection,
  types: QuestionType[],
  includeMastered: boolean
) {
  const tSet = new Set(types.length ? types : ["single"]);
  const allStatic = questions.filter(
    (q) => isInScope(q, scope) && tSet.has(q.type)
  );
  const available = includeMastered
    ? allStatic
    : allStatic.filter((q) => !q.mastered);
  const officialPool = available.filter((q) => q.origin === "official");
  const variantPool = available.filter((q) => q.origin !== "official");
  const unseenStatic = available.filter((q) => (q.seenCount || 0) === 0);
  const procFams =
    hasProceduralBank && tSet.has("single")
      ? PROCEDURAL_GENERATORS.filter((pf) => isInScope(pf, scope))
      : [];
  const totalOfficialInScope = allStatic.filter(
    (q) => q.origin === "official"
  ).length;
  return {
    allStatic,
    officialPool,
    variantPool,
    unseenStatic,
    procFams,
    totalOfficialInScope,
    hasInfiniteVariants: procFams.length > 0,
  };
}

function sortAntiRepeat(pool: Question[], usedConcepts: Set<string>): Question[] {
  return [...pool].sort((a, b) => {
    const aUnseen = (a.seenCount || 0) === 0 ? 0 : 1;
    const bUnseen = (b.seenCount || 0) === 0 ? 0 : 1;
    if (aUnseen !== bUnseen) return aUnseen - bUnseen;
    const aC = usedConcepts.has(normText(a.concept || a.family || "")) ? 1 : 0;
    const bC = usedConcepts.has(normText(b.concept || b.family || "")) ? 1 : 0;
    if (aC !== bC) return aC - bC;
    if ((a.seenCount || 0) !== (b.seenCount || 0)) {
      return (a.seenCount || 0) - (b.seenCount || 0);
    }
    if ((a.lastSeenMs || 0) !== (b.lastSeenMs || 0)) {
      return (a.lastSeenMs || 0) - (b.lastSeenMs || 0);
    }
    return Math.random() - 0.5;
  });
}

export function buildSessionBatch(params: {
  questions: Question[];
  hasProceduralBank: boolean;
  scope: ScopeSelection;
  count: number;
  originFilter: OriginFilter;
  officialPct: number;
  types: QuestionType[];
  includeMastered: boolean;
  usedIds?: Set<string>;
  usedFamilies?: Set<string>;
  usedConcepts?: Set<string>;
  onlyWrong?: boolean;
}) {
  const {
    questions,
    hasProceduralBank,
    scope,
    count,
    originFilter,
    officialPct,
    types,
    includeMastered,
    onlyWrong = false,
  } = params;

  const pools = getScopedPools(
    questions,
    hasProceduralBank,
    scope,
    types,
    includeMastered
  );
  const localUsedIds = new Set(params.usedIds || []);
  const localUsedFamilies = new Set(params.usedFamilies || []);
  const localUsedConcepts = new Set(params.usedConcepts || []);

  let offPool = pools.officialPool.filter((q) => !localUsedIds.has(q.id));
  let varPool = pools.variantPool.filter((q) => !localUsedIds.has(q.id));
  if (onlyWrong) {
    offPool = offPool.filter((q) => q.wrongCount > 0 || q.partialCount > 0);
    varPool = varPool.filter((q) => q.wrongCount > 0 || q.partialCount > 0);
  }
  const procPool = onlyWrong ? [] : pools.procFams;

  const targetCount = Math.max(1, count);
  let wantOff = 0;
  let wantVar = 0;
  if (originFilter === "official") {
    wantOff = targetCount;
  } else if (originFilter === "variant") {
    wantVar = targetCount;
  } else {
    wantOff = Math.round(
      targetCount * (Math.max(0, Math.min(100, officialPct)) / 100)
    );
    wantVar = targetCount - wantOff;
  }

  const chosen: Question[] = [];
  let actualOff = 0;
  let actualVar = 0;

  const pickStatic = (pool: Question[], maxTake: number): number => {
    let taken = 0;
    const ordered = sortAntiRepeat(pool, localUsedConcepts);
    for (const q of ordered) {
      if (taken >= maxTake) break;
      if (localUsedIds.has(q.id)) continue;
      const key = normText(q.family || q.concept || "");
      if (key && (localUsedFamilies.has(key) || localUsedConcepts.has(key))) {
        continue;
      }
      chosen.push(shuffleQuestionForSession(q));
      localUsedIds.add(q.id);
      if (key) {
        localUsedFamilies.add(key);
        localUsedConcepts.add(key);
      }
      taken++;
    }
    if (taken < maxTake) {
      for (const q of ordered) {
        if (taken >= maxTake) break;
        if (localUsedIds.has(q.id)) continue;
        chosen.push(shuffleQuestionForSession(q));
        localUsedIds.add(q.id);
        const key = normText(q.concept || q.family || "");
        if (key) localUsedConcepts.add(key);
        taken++;
      }
    }
    return taken;
  };

  const pickProcedural = (maxTake: number): number => {
    let taken = 0;
    const unused = shuffle(
      procPool.filter((pf) => !localUsedFamilies.has(normText(pf.id)))
    );
    const ordered = [
      ...unused,
      ...shuffle(procPool.filter((pf) => localUsedFamilies.has(normText(pf.id)))),
    ];
    for (const pf of ordered) {
      if (taken >= maxTake) break;
      let q = pf.generate();
      let tries = 0;
      while (localUsedIds.has(q.id) && tries < 6) {
        q = pf.generate();
        tries++;
      }
      chosen.push(shuffleQuestionForSession(q));
      localUsedIds.add(q.id);
      localUsedFamilies.add(normText(pf.id));
      localUsedConcepts.add(normText(q.concept));
      taken++;
    }
    return taken;
  };

  if (wantOff > 0) actualOff += pickStatic(offPool, wantOff);
  if (wantVar > 0) {
    actualVar += pickStatic(varPool, Math.min(varPool.length, wantVar));
    if (actualVar < wantVar && procPool.length > 0) {
      actualVar += pickProcedural(wantVar - actualVar);
    }
  }

  if (chosen.length < targetCount) {
    if (originFilter !== "official") {
      actualVar += pickStatic(varPool, targetCount - chosen.length);
      if (chosen.length < targetCount && procPool.length > 0) {
        actualVar += pickProcedural(targetCount - chosen.length);
      }
    }
    if (chosen.length < targetCount && originFilter !== "variant") {
      actualOff += pickStatic(offPool, targetCount - chosen.length);
    }
  }

  let mixNotice = "";
  if (
    originFilter === "mixed" &&
    chosen.length > 0 &&
    (actualOff !== wantOff || actualVar !== wantVar)
  ) {
    mixNotice = `Reparto ajustado: ${actualOff} oficial${
      actualOff === 1 ? "" : "es"
    } · ${actualVar} variante${
      actualVar === 1 ? "" : "s"
    } (solicitado ${wantOff}/${wantVar} al ${officialPct}%).`;
  }

  return {
    items: shuffle(chosen),
    actualOff,
    actualVar,
    mixNotice,
    usedIds: localUsedIds,
    usedFamilies: localUsedFamilies,
    usedConcepts: localUsedConcepts,
  };
}

// =========================================================================
// Fragmentación de texto (máx. 12.000 chars por fragmento)
// =========================================================================

export function splitTextIntoChunks(
  rawText: string,
  defaultTitle: string,
  blockId = "",
  topicId = "unclassified"
): Array<{ title: string; blockId: string; topicId: string; content: string; orderIndex: number }> {
  const clean = String(rawText || "").replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  const chunks: Array<{
    title: string;
    blockId: string;
    topicId: string;
    content: string;
    orderIndex: number;
  }> = [];
  const targetSize = 3500;
  let offset = 0;
  let order = 0;
  while (offset < clean.length) {
    let end = Math.min(offset + targetSize, clean.length);
    if (end < clean.length) {
      const nl = clean.lastIndexOf("\n\n", end);
      if (nl > offset + 800) end = nl;
    }
    const piece = clean.slice(offset, end).trim().slice(0, MAX_CHUNK_CONTENT_LEN);
    if (piece.length > 0) {
      chunks.push({
        title:
          clean.length > targetSize
            ? `${defaultTitle} · Parte ${order + 1}`
            : defaultTitle,
        blockId,
        topicId,
        content: piece,
        orderIndex: order,
      });
      order++;
    }
    offset = end;
  }
  return chunks;
}

export function buildTreeSchemaText(blocks: Block[], topics: Topic[]): string {
  const sorted = [...blocks].sort((a, b) => a.orderIndex - b.orderIndex);
  return sorted
    .map((b) => {
      const bTopics = topics.filter((t) => t.blockId === b.id);
      const tLines = bTopics.length
        ? bTopics
            .map((t) => `  * topicId="${t.id}" nombre="${t.name}"`)
            .join("\n")
        : `  * (sin temas aún)`;
      return `- blockId="${b.id}" nombre="${b.name}"\n${tLines}`;
    })
    .join("\n");
}

export interface FigureLookupEntry {
  id: string;
  title: string;
  caption?: string;
  kind?: VisualFigureKind;
  role?: VisualFigureRole;
  pageNumber?: number;
  sourceFileName?: string;
}

export function validateAiQuestions(
  rawList: unknown,
  blocks: Block[],
  topics: Topic[],
  existingQuestions: Array<{ prompt: string; concept?: string; options?: string[] }>,
  fallbackOrigin: QuestionOrigin = "variant",
  fallbackBlockId = "",
  fallbackTopicId = "unclassified",
  figureLookup: FigureLookupEntry[] = [],
  contentLanguage: "es" | "en" = "es"
): { candidates: CandidateQuestion[]; warnings: string[] } {
  const arr = Array.isArray(rawList) ? rawList : [];
  const blockSet = new Set(blocks.map((b) => b.id));
  const topicMap = new Map(topics.map((t) => [t.id, t]));
  const figureMap = new Map(figureLookup.map((f) => [f.id, f]));
  const candidates: CandidateQuestion[] = [];
  const warnings: string[] = [];

  arr.forEach((raw, idx) => {
    const label = `Pregunta #${idx + 1}`;
    if (!raw || typeof raw !== "object") {
      warnings.push(`${label}: formato inválido.`);
      return;
    }
    const r = raw as Record<string, unknown>;
    const prompt = String(r.prompt || "").trim();
    if (prompt.length < 6) {
      warnings.push(`${label}: enunciado demasiado corto.`);
      return;
    }
    const rawType = String(r.type || "single");
    const type: QuestionType =
      rawType === "tf" || rawType === "multi" ? rawType : "single";

    let options = Array.isArray(r.options)
      ? Array.from(
          new Set(r.options.map((x) => String(x ?? "").trim()).filter(Boolean))
        )
      : [];
    if (type === "tf") {
      options = contentLanguage === "en" ? ["True", "False"] : ["Verdadero", "Falso"];
    }
    if (options.length < 2 || options.length > 6) {
      warnings.push(
        `${label}: necesita entre 2 y 6 opciones distintas (recibidas ${options.length}).`
      );
      return;
    }

    let correctIndices = Array.isArray(r.correctIndices)
      ? r.correctIndices
          .map((x) => Number(x))
          .filter((n) => Number.isInteger(n) && n >= 0 && n < options.length)
      : [];
    correctIndices = Array.from(new Set(correctIndices)).sort((a, b) => a - b);
    if (type !== "multi" && correctIndices.length > 1) {
      correctIndices = [correctIndices[0]];
    }
    if (correctIndices.length < 1) {
      warnings.push(`${label}: sin índice correcto válido.`);
      return;
    }

    let topicId = String(r.topicId || "").trim();
    let blockId = String(r.blockId || "").trim();
    if (topicMap.has(topicId)) {
      blockId = topicMap.get(topicId)!.blockId;
    } else if (!blockSet.has(blockId)) {
      blockId = blockSet.has(fallbackBlockId) ? fallbackBlockId : "";
      topicId = topicMap.has(fallbackTopicId)
        ? fallbackTopicId
        : "unclassified";
    } else {
      topicId = "unclassified";
    }

    const rawConf = String(r.classificationConfidence || "high");
    const classificationConfidence: ConfidenceLevel =
      !blockId || rawConf === "low" ? "low" : "high";

    const rawOrigin = String(r.origin || fallbackOrigin);
    const origin: QuestionOrigin =
      rawOrigin === "official" || rawOrigin === "extra"
        ? rawOrigin
        : fallbackOrigin === "official"
          ? "official"
          : "variant";

    const concept = String(r.concept || "").trim() || prompt.slice(0, 40);
    const duplicateReason =
      origin === "official"
        ? findExactDuplicateReason(
            { prompt, options },
            [...existingQuestions, ...candidates]
          )
        : findDuplicateReason(
            { prompt, concept },
            [...existingQuestions, ...candidates]
          );

    let visualText = String(r.visualText || "").trim();
    const matchedFigureId = String(r.matchedFigureId || "").trim();
    const matchedFig = matchedFigureId ? figureMap.get(matchedFigureId) : undefined;
    if (matchedFig) {
      visualText = serializeVisualSpec({
        type: "figure",
        figureId: matchedFig.id,
        title: matchedFig.title,
        ...(matchedFig.caption ? { caption: matchedFig.caption } : {}),
        ...(matchedFig.kind ? { kind: matchedFig.kind } : {}),
        ...(matchedFig.role ? { role: matchedFig.role } : {}),
        ...(matchedFig.pageNumber ? { pageNumber: matchedFig.pageNumber } : {}),
        ...(matchedFig.sourceFileName ? { sourceFileName: matchedFig.sourceFileName } : {}),
      });
    } else if (r.generatedVisual && typeof r.generatedVisual === "object") {
      const gv = r.generatedVisual as Record<string, unknown>;
      if (gv.type === "chart") {
        const chartSpec = normalizeChartSpec(gv);
        if (chartSpec) visualText = serializeVisualSpec(chartSpec);
      } else if (gv.type === "table") {
        const tableSpec = normalizeTableSpec(gv);
        if (tableSpec) visualText = serializeVisualSpec(tableSpec);
      }
    }

    candidates.push({
      tempId: makeId("cand"),
      type,
      origin,
      blockId,
      topicId,
      family: String(r.family || "").trim() || normText(concept).replace(/\s+/g, "-").slice(0, 32),
      concept,
      classificationConfidence,
      sourceSection: String(r.sourceSection || "").trim(),
      sourceQuote: String(r.sourceQuote || "").trim(),
      prompt,
      visualText,
      options,
      correctIndices,
      explanation:
        String(r.explanation || "").trim() || "Revisa la teoría de referencia.",
      selected: !duplicateReason,
      duplicateReason,
    });
  });

  return { candidates, warnings };
}

export function computeCoverage(
  questions: Question[],
  sourceFiles: SourceFile[],
  scope: ScopeSelection = {
    mode: "all",
    blockId: null,
    topicId: null,
    blockIds: [],
    topicIds: [],
  }
) {
  const scopedQ = questions.filter((q) => isInScope(q, scope));
  const unseenCount = scopedQ.filter(
    (q) => (q.seenCount || 0) === 0 && !q.mastered
  ).length;
  const masteredCount = scopedQ.filter((q) => q.mastered).length;
  const wrongCount = scopedQ.filter((q) => q.wrongCount > 0).length;
  let totalChunks = 0;
  let coveredChunks = 0;
  for (const f of sourceFiles) {
    totalChunks += f.chunkCount || 0;
    coveredChunks += f.coveredChunkCount || 0;
  }
  return {
    totalQuestions: scopedQ.length,
    unseenCount,
    masteredCount,
    wrongCount,
    totalChunks,
    coveredChunks,
  };
}
