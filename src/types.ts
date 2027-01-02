export type ThemeMode = "dark" | "light";
export type ContentLanguage = "es" | "en";
export type QuestionType = "single" | "tf" | "multi";
export type QuestionOrigin = "official" | "variant" | "extra";
export type ConfidenceLevel = "high" | "low";
export type SourceFileRole = "theory" | "official";
export type MultiCriterion = "all_or_nothing" | "partial";
export type PartialFloor = "zero" | "penalty";
export type OriginFilter = "mixed" | "official" | "variant";
export type ScopeMode = "all" | "block" | "topic" | "custom";

export interface UserProfileDoc {
  themeMode: ThemeMode;
  activeSubjectId: string;
  seededSample: boolean;
  displayName?: string;
}

export interface SubjectDoc {
  name: string;
  desc: string;
  examCount: number;
  examTimeMin: number;
  passScore: number;
  penalty: number;
  defaultOptsCount: number;
  officialPct: number;
  studyLen: number;
  studyPenalty: number;
  streak: number;
  bestStreak: number;
  totalSolved: number;
  hasProceduralBank: boolean;
}

export interface Subject extends SubjectDoc {
  id: string;
}

export interface BlockDoc {
  name: string;
  colorHex: string;
  orderIndex: number;
}

export interface Block extends BlockDoc {
  id: string;
}

export interface TopicDoc {
  blockId: string;
  name: string;
  desc: string;
}

export interface Topic extends TopicDoc {
  id: string;
}

export interface QuestionDoc {
  type: QuestionType;
  origin: QuestionOrigin;
  blockId: string;
  topicId: string;
  family: string;
  concept: string;
  classificationConfidence: ConfidenceLevel;
  sourceSection: string;
  sourceQuote: string;
  prompt: string;
  visualText: string;
  options: string[];
  correctIndices: number[];
  explanation: string;
  seenCount: number;
  correctCount: number;
  wrongCount: number;
  partialCount: number;
  lastSeenMs: number;
  mastered: boolean;
}

export interface Question extends QuestionDoc {
  id: string;
  isProcedural?: boolean;
}

export interface SourceFileDoc {
  name: string;
  mimeType: string;
  role: SourceFileRole;
  sizeBytes: number;
  chunkCount: number;
  coveredChunkCount: number;
  styleSummary: string;
}

export interface SourceFile extends SourceFileDoc {
  id: string;
  chunks?: SourceChunk[];
}

export interface SourceChunkDoc {
  title: string;
  blockId: string;
  topicId: string;
  content: string;
  orderIndex: number;
  askedCount: number;
  lastUsedMs: number;
}

export interface SourceChunk extends SourceChunkDoc {
  id: string;
}

export interface ExamHistoryDoc {
  dateLabel: string;
  score10: number;
  okCount: number;
  partialCount: number;
  badCount: number;
  blankCount: number;
  totalCount: number;
  timeLabel: string;
  varietyLabel: string;
  multiCriterion: string;
}

export interface ExamHistory extends ExamHistoryDoc {
  id: string;
}

export interface SubjectBundle {
  subject: Subject;
  blocks: Block[];
  topics: Topic[];
  questions: Question[];
  sourceFiles: SourceFile[];
  examHistory: ExamHistory[];
  truncated?: {
    questions?: boolean;
    sourceFiles?: boolean;
    examHistory?: boolean;
  };
}

export interface ScopeSelection {
  mode: ScopeMode;
  blockId: string | null;
  topicId: string | null;
  blockIds: string[];
  topicIds: string[];
}

export interface ScoreResult {
  status: "ok" | "partial" | "bad" | "blank";
  score: number;
  maxScore: number;
  label: string;
}

export interface QuizSession {
  subjectId: string;
  mode: "exam" | "study";
  scope: ScopeSelection;
  types: QuestionType[];
  originFilter: OriginFilter;
  officialPct: number;
  penalty: number;
  multiCriterion: MultiCriterion | null;
  partialFloor: PartialFloor;
  includeMastered: boolean;
  infinite: boolean;
  items: Question[];
  answers: Array<number[]>;
  checked: boolean[];
  flagged: boolean[];
  usedIds: Set<string>;
  usedFamilies: Set<string>;
  usedConcepts: Set<string>;
  mixNotice: string;
  index: number;
  startMs: number;
  timeLeftSec: number;
  hasTimer: boolean;
}

export interface SessionRecord {
  question: Question;
  selectedIndices: number[];
  result: ScoreResult;
}

export interface SessionSummary {
  subjectId: string;
  mode: "exam" | "study";
  score10: number;
  totalPts: number;
  totalCount: number;
  okCount: number;
  partialCount: number;
  badCount: number;
  blankCount: number;
  timeLabel: string;
  varietyLabel: string;
  penalty: number;
  hasMulti: boolean;
  multiCriterion: MultiCriterion | null;
  partialFloor: PartialFloor;
  blockStats: Record<string, { pts: number; n: number; ok: number }>;
  topicStats: Record<
    string,
    { blockId: string; topicId: string; pts: number; n: number; ok: number }
  >;
  records: SessionRecord[];
}

export interface CandidateQuestion {
  tempId: string;
  type: QuestionType;
  origin: QuestionOrigin;
  blockId: string;
  topicId: string;
  family: string;
  concept: string;
  classificationConfidence: ConfidenceLevel;
  sourceSection: string;
  sourceQuote: string;
  prompt: string;
  visualText: string;
  options: string[];
  correctIndices: number[];
  explanation: string;
  selected: boolean;
  duplicateReason: string | null;
}

export type MainTab = "quiz" | "subjects" | "settings";
export type SubjectsSubtab = "structure" | "files" | "bank" | "coverage";
