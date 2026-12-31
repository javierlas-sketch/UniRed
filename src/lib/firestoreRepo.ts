import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  writeBatch,
  type CollectionReference,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
} from "firebase/firestore";
import type { User } from "firebase/auth";
import { db, handleFirestoreError, OperationType } from "../firebase";
import {
  SAMPLE_BLOCKS,
  SAMPLE_QUESTIONS,
  SAMPLE_SUBJECT_DOC,
  SAMPLE_SUBJECT_ID,
  SAMPLE_TOPICS,
} from "./sampleData";
import { MAX_CHUNK_CONTENT_LEN, makeId } from "./quizEngine";
import {
  getCachedChunks,
  getInFlightChunksRequest,
  invalidateFileChunks,
  invalidateSubjectChunks,
  patchCachedChunksUsage,
  resetCachedChunksUsage,
  setCachedChunks,
  setInFlightChunksRequest,
} from "./chunkCache";
import type {
  Block,
  BlockDoc,
  ExamHistory,
  ExamHistoryDoc,
  Question,
  QuestionDoc,
  SourceChunk,
  SourceChunkDoc,
  SourceFile,
  SourceFileDoc,
  Subject,
  SubjectBundle,
  SubjectDoc,
  ThemeMode,
  Topic,
  TopicDoc,
  UserProfileDoc,
} from "../types";

// Quitar cualquier campo `id` antes de persistir para respetar 1:1 las reglas Android
function stripId<T extends object>(obj: T): Omit<T, "id"> {
  const clone = { ...obj } as Record<string, unknown>;
  delete clone.id;
  return clone as Omit<T, "id">;
}

function userDocRef(uid: string) {
  return doc(db, "users", uid);
}
function subjectsCol(uid: string) {
  return collection(db, "users", uid, "subjects");
}
function subjectDocRef(uid: string, subjectId: string) {
  return doc(db, "users", uid, "subjects", subjectId);
}
function blocksCol(uid: string, subjectId: string) {
  return collection(db, "users", uid, "subjects", subjectId, "blocks");
}
function blockDocRef(uid: string, subjectId: string, blockId: string) {
  return doc(db, "users", uid, "subjects", subjectId, "blocks", blockId);
}
function topicsCol(uid: string, subjectId: string) {
  return collection(db, "users", uid, "subjects", subjectId, "topics");
}
function topicDocRef(uid: string, subjectId: string, topicId: string) {
  return doc(db, "users", uid, "subjects", subjectId, "topics", topicId);
}
function questionsCol(uid: string, subjectId: string) {
  return collection(db, "users", uid, "subjects", subjectId, "questions");
}
function questionDocRef(uid: string, subjectId: string, questionId: string) {
  return doc(db, "users", uid, "subjects", subjectId, "questions", questionId);
}
function sourceFilesCol(uid: string, subjectId: string) {
  return collection(db, "users", uid, "subjects", subjectId, "sourceFiles");
}
function sourceFileDocRef(uid: string, subjectId: string, fileId: string) {
  return doc(db, "users", uid, "subjects", subjectId, "sourceFiles", fileId);
}
function chunksCol(uid: string, subjectId: string, fileId: string) {
  return collection(
    db,
    "users",
    uid,
    "subjects",
    subjectId,
    "sourceFiles",
    fileId,
    "chunks"
  );
}
function chunkDocRef(
  uid: string,
  subjectId: string,
  fileId: string,
  chunkId: string
) {
  return doc(
    db,
    "users",
    uid,
    "subjects",
    subjectId,
    "sourceFiles",
    fileId,
    "chunks",
    chunkId
  );
}
function examHistoryCol(uid: string, subjectId: string) {
  return collection(db, "users", uid, "subjects", subjectId, "examHistory");
}
function examHistoryDocRef(uid: string, subjectId: string, historyId: string) {
  return doc(
    db,
    "users",
    uid,
    "subjects",
    subjectId,
    "examHistory",
    historyId
  );
}

// =========================================================================
// Perfil de usuario y siembra única de subj_redes_muestra
// =========================================================================

export async function loadAndBootstrapUser(user: User): Promise<UserProfileDoc> {
  const uid = user.uid;
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(userDocRef(uid));
    let profile: UserProfileDoc;

    if (!snap.exists()) {
      profile = {
        themeMode: "dark",
        activeSubjectId: SAMPLE_SUBJECT_ID,
        seededSample: false,
        displayName: user.displayName || user.email || undefined,
      };
      const payload: Record<string, unknown> = {
        themeMode: profile.themeMode,
        activeSubjectId: profile.activeSubjectId,
        seededSample: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (profile.displayName) payload.displayName = profile.displayName;
      await setDoc(userDocRef(uid), payload);
    } else {
      const data = snap.data() as Partial<UserProfileDoc>;
      profile = {
        themeMode: data.themeMode === "light" ? "light" : "dark",
        activeSubjectId: String(data.activeSubjectId || SAMPLE_SUBJECT_ID),
        seededSample: data.seededSample === true,
        displayName: data.displayName || user.displayName || undefined,
      };
    }

    if (!profile.seededSample) {
      await seedSampleRedes(uid);
      profile.seededSample = true;
      profile.activeSubjectId = SAMPLE_SUBJECT_ID;
      await updateDoc(userDocRef(uid), {
        seededSample: true,
        activeSubjectId: SAMPLE_SUBJECT_ID,
        updatedAt: serverTimestamp(),
      });
    }

    return profile;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function seedSampleRedes(uid: string): Promise<void> {
  const path = `users/${uid}/subjects/${SAMPLE_SUBJECT_ID}`;
  try {
    const batch = writeBatch(db);
    batch.set(subjectDocRef(uid, SAMPLE_SUBJECT_ID), {
      ...stripId(SAMPLE_SUBJECT_DOC),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    for (const blk of SAMPLE_BLOCKS) {
      batch.set(blockDocRef(uid, SAMPLE_SUBJECT_ID, blk.id), {
        ...stripId(blk.data),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    for (const top of SAMPLE_TOPICS) {
      batch.set(topicDocRef(uid, SAMPLE_SUBJECT_ID, top.id), {
        ...stripId(top.data),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    for (const q of SAMPLE_QUESTIONS) {
      batch.set(questionDocRef(uid, SAMPLE_SUBJECT_ID, q.id), {
        ...stripId(q.data),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateUserTheme(
  uid: string,
  themeMode: ThemeMode
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(userDocRef(uid), {
      themeMode,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateUserActiveSubject(
  uid: string,
  activeSubjectId: string
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(userDocRef(uid), {
      activeSubjectId,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// =========================================================================
// Lectura de asignaturas y bundle de la asignatura activa
// =========================================================================

export async function fetchSubjects(uid: string): Promise<Subject[]> {
  const path = `users/${uid}/subjects`;
  try {
    const q = query(subjectsCol(uid), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data() as Partial<SubjectDoc>;
      return {
        id: d.id,
        name: String(data.name || "Asignatura"),
        desc: String(data.desc || ""),
        examCount: Number(data.examCount) || 10,
        examTimeMin: Number(data.examTimeMin ?? 15),
        passScore: Number(data.passScore ?? 5),
        penalty: Number(data.penalty ?? 1 / 3),
        defaultOptsCount: Number(data.defaultOptsCount) || 4,
        officialPct: Number(data.officialPct ?? 50),
        studyLen: Number(data.studyLen ?? 10),
        studyPenalty: Number(data.studyPenalty ?? 0),
        streak: Number(data.streak) || 0,
        bestStreak: Number(data.bestStreak) || 0,
        totalSolved: Number(data.totalSolved) || 0,
        hasProceduralBank: Boolean(data.hasProceduralBank),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchSubjectBundle(
  uid: string,
  subject: Subject
): Promise<SubjectBundle> {
  const basePath = `users/${uid}/subjects/${subject.id}`;
  try {
    const QUESTIONS_CAP = 600;
    const FILES_CAP = 100;
    const HISTORY_CAP = 100;
    const [bSnap, tSnap, qSnap, fSnap, hSnap] = await Promise.all([
      getDocs(query(blocksCol(uid, subject.id), orderBy("orderIndex"), limit(100))),
      getDocs(query(topicsCol(uid, subject.id), limit(300))),
      getDocs(query(questionsCol(uid, subject.id), limit(QUESTIONS_CAP))),
      getDocs(query(sourceFilesCol(uid, subject.id), limit(FILES_CAP))),
      getDocs(query(examHistoryCol(uid, subject.id), limit(HISTORY_CAP))),
    ]);

    const blocks: Block[] = bSnap.docs.map((d) => {
      const data = d.data() as Partial<BlockDoc>;
      return {
        id: d.id,
        name: String(data.name || "Bloque"),
        colorHex: String(data.colorHex || "#38BDF8"),
        orderIndex: Number(data.orderIndex ?? 1),
      };
    });

    const topics: Topic[] = tSnap.docs.map((d) => {
      const data = d.data() as Partial<TopicDoc>;
      return {
        id: d.id,
        blockId: String(data.blockId || ""),
        name: String(data.name || "Tema"),
        desc: String(data.desc || ""),
      };
    });

    const questions: Question[] = qSnap.docs.map((d) => {
      const data = d.data() as Partial<QuestionDoc>;
      const type =
        data.type === "tf" || data.type === "multi" ? data.type : "single";
      const origin =
        data.origin === "official" || data.origin === "extra"
          ? data.origin
          : "variant";
      return {
        id: d.id,
        type,
        origin,
        blockId: String(data.blockId || ""),
        topicId: String(data.topicId || "unclassified"),
        family: String(data.family || ""),
        concept: String(data.concept || ""),
        classificationConfidence:
          data.classificationConfidence === "low" ? "low" : "high",
        sourceSection: String(data.sourceSection || ""),
        sourceQuote: String(data.sourceQuote || ""),
        prompt: String(data.prompt || ""),
        visualText: String(data.visualText || ""),
        options: Array.isArray(data.options)
          ? data.options.map((o) => String(o))
          : [],
        correctIndices: Array.isArray(data.correctIndices)
          ? data.correctIndices.map((i) => Number(i))
          : [0],
        explanation: String(data.explanation || ""),
        seenCount: Number(data.seenCount) || 0,
        correctCount: Number(data.correctCount) || 0,
        wrongCount: Number(data.wrongCount) || 0,
        partialCount: Number(data.partialCount) || 0,
        lastSeenMs: Number(data.lastSeenMs) || 0,
        mastered: Boolean(data.mastered),
      };
    });

    const sourceFiles: SourceFile[] = fSnap.docs.map((d) => {
      const data = d.data() as Partial<SourceFileDoc>;
      return {
        id: d.id,
        name: String(data.name || "archivo"),
        mimeType: String(data.mimeType || "text/plain"),
        role: data.role === "official" ? "official" : "theory",
        sizeBytes: Number(data.sizeBytes) || 0,
        chunkCount: Number(data.chunkCount) || 0,
        coveredChunkCount: Number(data.coveredChunkCount) || 0,
        styleSummary: String(data.styleSummary || ""),
      };
    });

    const examHistory: ExamHistory[] = hSnap.docs
      .map((d) => {
        const data = d.data() as Partial<ExamHistoryDoc>;
        return {
          id: d.id,
          dateLabel: String(data.dateLabel || ""),
          score10: Number(data.score10) || 0,
          okCount: Number(data.okCount) || 0,
          partialCount: Number(data.partialCount) || 0,
          badCount: Number(data.badCount) || 0,
          blankCount: Number(data.blankCount) || 0,
          totalCount: Number(data.totalCount) || 0,
          timeLabel: String(data.timeLabel || "—"),
          varietyLabel: String(data.varietyLabel || "—"),
          multiCriterion: String(data.multiCriterion || "—"),
        };
      })
      .reverse();

    const truncated = {
      questions: qSnap.docs.length >= QUESTIONS_CAP,
      sourceFiles: fSnap.docs.length >= FILES_CAP,
      examHistory: hSnap.docs.length >= HISTORY_CAP,
    };

    return {
      subject,
      blocks,
      topics,
      questions,
      sourceFiles,
      examHistory,
      ...(truncated.questions || truncated.sourceFiles || truncated.examHistory
        ? { truncated }
        : {}),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, basePath);
  }
}

async function deleteCollectionInBatches(
  colRef: CollectionReference,
  batchSize = 400
): Promise<void> {
  while (true) {
    const snap = await getDocs(query(colRef, limit(batchSize)));
    if (snap.empty) break;
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    if (snap.docs.length < batchSize) break;
  }
}

export async function fetchFileChunks(
  uid: string,
  subjectId: string,
  fileId: string,
  options: { forceRefresh?: boolean } = {}
): Promise<SourceChunk[]> {
  const path = `users/${uid}/subjects/${subjectId}/sourceFiles/${fileId}/chunks`;

  if (!options.forceRefresh) {
    const cached = getCachedChunks(uid, subjectId, fileId);
    if (cached) return cached;
    const inflight = getInFlightChunksRequest(uid, subjectId, fileId);
    if (inflight) return inflight;
  }

  const reqPromise = (async (): Promise<SourceChunk[]> => {
    try {
      const results: SourceChunk[] = [];
      const pageSize = 400;
      const maxTotal = 2000;
      let lastDoc: QueryDocumentSnapshot<DocumentData> | null = null;

      while (results.length < maxTotal) {
        const q: Query<DocumentData> = lastDoc
          ? query(
              chunksCol(uid, subjectId, fileId),
              orderBy("orderIndex"),
              startAfter(lastDoc),
              limit(pageSize)
            )
          : query(
              chunksCol(uid, subjectId, fileId),
              orderBy("orderIndex"),
              limit(pageSize)
            );
        const snap = await getDocs(q);
        if (snap.empty) break;

        for (const d of snap.docs) {
          const data = d.data() as Partial<SourceChunkDoc>;
          results.push({
            id: d.id,
            title: String(data.title || "Fragmento"),
            blockId: String(data.blockId || ""),
            topicId: String(data.topicId || "unclassified"),
            content: String(data.content || ""),
            orderIndex: Number(data.orderIndex ?? 0),
            askedCount: Number(data.askedCount) || 0,
            lastUsedMs: Number(data.lastUsedMs) || 0,
          });
        }
        if (snap.docs.length < pageSize) break;
        lastDoc = snap.docs[snap.docs.length - 1];
      }

      setCachedChunks(uid, subjectId, fileId, results);
      return results;
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  })();

  setInFlightChunksRequest(uid, subjectId, fileId, reqPromise);
  return reqPromise;
}

// =========================================================================
// CRUD Asignaturas
// =========================================================================

export async function createSubject(
  uid: string,
  data: SubjectDoc,
  explicitId?: string
): Promise<Subject> {
  const id = explicitId || makeId("subj");
  const path = `users/${uid}/subjects/${id}`;
  try {
    await setDoc(subjectDocRef(uid, id), {
      ...stripId(data),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { id, ...data };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateSubject(
  uid: string,
  subjectId: string,
  patch: Partial<SubjectDoc>
): Promise<void> {
  const path = `users/${uid}/subjects/${subjectId}`;
  try {
    await updateDoc(subjectDocRef(uid, subjectId), {
      ...stripId(patch),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteSubjectDeep(
  uid: string,
  subjectId: string
): Promise<void> {
  const path = `users/${uid}/subjects/${subjectId}`;
  try {
    // Borrar subcolección chunks de cada archivo sin límite de 200
    while (true) {
      const fSnap = await getDocs(query(sourceFilesCol(uid, subjectId), limit(100)));
      if (fSnap.empty) break;
      for (const fDoc of fSnap.docs) {
        await deleteCollectionInBatches(chunksCol(uid, subjectId, fDoc.id), 400);
      }
      const batch = writeBatch(db);
      fSnap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      if (fSnap.docs.length < 100) break;
    }

    await deleteCollectionInBatches(blocksCol(uid, subjectId), 400);
    await deleteCollectionInBatches(topicsCol(uid, subjectId), 400);
    await deleteCollectionInBatches(questionsCol(uid, subjectId), 400);
    await deleteCollectionInBatches(examHistoryCol(uid, subjectId), 400);
    await deleteDoc(subjectDocRef(uid, subjectId));
    invalidateSubjectChunks(uid, subjectId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// =========================================================================
// CRUD Bloques y Temas
// =========================================================================

export async function createBlock(
  uid: string,
  subjectId: string,
  data: BlockDoc,
  explicitId?: string
): Promise<Block> {
  const id = explicitId || makeId("blk");
  const path = `users/${uid}/subjects/${subjectId}/blocks/${id}`;
  try {
    await setDoc(blockDocRef(uid, subjectId, id), {
      ...stripId(data),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { id, ...data };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateBlock(
  uid: string,
  subjectId: string,
  blockId: string,
  patch: Partial<BlockDoc>
): Promise<void> {
  const path = `users/${uid}/subjects/${subjectId}/blocks/${blockId}`;
  try {
    await updateDoc(blockDocRef(uid, subjectId, blockId), {
      ...stripId(patch),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteBlock(
  uid: string,
  subjectId: string,
  blockId: string
): Promise<void> {
  const path = `users/${uid}/subjects/${subjectId}/blocks/${blockId}`;
  try {
    await deleteDoc(blockDocRef(uid, subjectId, blockId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createTopic(
  uid: string,
  subjectId: string,
  data: TopicDoc,
  explicitId?: string
): Promise<Topic> {
  const id = explicitId || makeId("top");
  const path = `users/${uid}/subjects/${subjectId}/topics/${id}`;
  try {
    await setDoc(topicDocRef(uid, subjectId, id), {
      ...stripId(data),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { id, ...data };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateTopic(
  uid: string,
  subjectId: string,
  topicId: string,
  patch: Partial<TopicDoc>
): Promise<void> {
  const path = `users/${uid}/subjects/${subjectId}/topics/${topicId}`;
  try {
    await updateDoc(topicDocRef(uid, subjectId, topicId), {
      ...stripId(patch),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteTopic(
  uid: string,
  subjectId: string,
  topicId: string
): Promise<void> {
  const path = `users/${uid}/subjects/${subjectId}/topics/${topicId}`;
  try {
    await deleteDoc(topicDocRef(uid, subjectId, topicId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createTreeBatch(
  uid: string,
  subjectId: string,
  blocksToAdd: Array<{
    data: BlockDoc;
    topics: Array<{ name: string; desc: string }>;
  }>
): Promise<{ blocks: Block[]; topics: Topic[] }> {
  const path = `users/${uid}/subjects/${subjectId}/blocks`;
  try {
    const ops: Array<() => { ref: ReturnType<typeof blockDocRef>; payload: Record<string, unknown> }> = [];
    const createdBlocks: Block[] = [];
    const createdTopics: Topic[] = [];

    for (const item of blocksToAdd) {
      const blockId = makeId("blk");
      const blockPayload = stripId(item.data);
      createdBlocks.push({ id: blockId, ...blockPayload });
      ops.push(() => ({
        ref: blockDocRef(uid, subjectId, blockId),
        payload: {
          ...blockPayload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      }));

      for (const td of item.topics) {
        const topicId = makeId("top");
        const topicPayload: TopicDoc = {
          blockId,
          name: td.name,
          desc: td.desc,
        };
        createdTopics.push({ id: topicId, ...topicPayload });
        ops.push(() => ({
          ref: topicDocRef(uid, subjectId, topicId),
          payload: {
            ...stripId(topicPayload),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        }));
      }
    }

    for (let i = 0; i < ops.length; i += 400) {
      const batch = writeBatch(db);
      for (const makeOp of ops.slice(i, i + 400)) {
        const { ref, payload } = makeOp();
        batch.set(ref, payload);
      }
      await batch.commit();
    }

    return { blocks: createdBlocks, topics: createdTopics };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// =========================================================================
// CRUD Preguntas
// =========================================================================

export async function createQuestion(
  uid: string,
  subjectId: string,
  data: QuestionDoc,
  explicitId?: string
): Promise<Question> {
  const id = explicitId || makeId(data.origin === "official" ? "OF" : "VAR");
  const path = `users/${uid}/subjects/${subjectId}/questions/${id}`;
  try {
    const cleanOptions = data.options
      .map((o) => String(o).trim())
      .filter(Boolean)
      .slice(0, 6);
    const cleanIndices = Array.from(
      new Set(
        data.correctIndices.filter((i) => i >= 0 && i < cleanOptions.length)
      )
    ).slice(0, 6);
    const docPayload: QuestionDoc = {
      ...stripId(data),
      options: cleanOptions,
      correctIndices: cleanIndices.length ? cleanIndices : [0],
    };
    await setDoc(questionDocRef(uid, subjectId, id), {
      ...docPayload,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { id, ...docPayload };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function createQuestionsBatch(
  uid: string,
  subjectId: string,
  items: QuestionDoc[]
): Promise<Question[]> {
  const path = `users/${uid}/subjects/${subjectId}/questions`;
  try {
    const saved: Question[] = [];
    for (let i = 0; i < items.length; i += 400) {
      const slice = items.slice(i, i + 400);
      const batch = writeBatch(db);
      for (const data of slice) {
        const id = makeId(data.origin === "official" ? "OF" : "VAR");
        const cleanOptions = data.options
          .map((o) => String(o).trim())
          .filter(Boolean)
          .slice(0, 6);
        const cleanIndices = Array.from(
          new Set(
            data.correctIndices.filter((idx) => idx >= 0 && idx < cleanOptions.length)
          )
        ).slice(0, 6);
        const docPayload: QuestionDoc = {
          ...stripId(data),
          options: cleanOptions,
          correctIndices: cleanIndices.length ? cleanIndices : [0],
        };
        batch.set(questionDocRef(uid, subjectId, id), {
          ...docPayload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        saved.push({ id, ...docPayload });
      }
      await batch.commit();
    }
    return saved;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateQuestion(
  uid: string,
  subjectId: string,
  questionId: string,
  patch: Partial<QuestionDoc>
): Promise<void> {
  const path = `users/${uid}/subjects/${subjectId}/questions/${questionId}`;
  try {
    await updateDoc(questionDocRef(uid, subjectId, questionId), {
      ...stripId(patch),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteQuestion(
  uid: string,
  subjectId: string,
  questionId: string
): Promise<void> {
  const path = `users/${uid}/subjects/${subjectId}/questions/${questionId}`;
  try {
    await deleteDoc(questionDocRef(uid, subjectId, questionId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function batchUpdateQuestions(
  uid: string,
  subjectId: string,
  updates: Array<{ id: string; patch: Partial<QuestionDoc> }>
): Promise<void> {
  const path = `users/${uid}/subjects/${subjectId}/questions`;
  try {
    for (let i = 0; i < updates.length; i += 400) {
      const batch = writeBatch(db);
      for (const u of updates.slice(i, i + 400)) {
        batch.update(questionDocRef(uid, subjectId, u.id), {
          ...stripId(u.patch),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// =========================================================================
// CRUD Archivos fuente (sin blobs binarios) y fragmentos (<= 12.000 chars)
// =========================================================================

export async function createSourceFileWithChunks(
  uid: string,
  subjectId: string,
  fileDoc: SourceFileDoc,
  chunks: Array<Omit<SourceChunkDoc, "askedCount" | "lastUsedMs">>,
  explicitId?: string
): Promise<SourceFile> {
  const fileId = explicitId || makeId("file");
  const path = `users/${uid}/subjects/${subjectId}/sourceFiles/${fileId}`;
  try {
    const sanitizedFile: SourceFileDoc = {
      ...stripId(fileDoc),
      chunkCount: chunks.length,
      coveredChunkCount: 0,
    };

    const savedChunks: SourceChunk[] = chunks.map((c, idx) => {
      const cid = makeId("chk");
      const chunkPayload: SourceChunkDoc = {
        title: String(c.title || `Parte ${idx + 1}`).slice(0, 160),
        blockId: String(c.blockId || ""),
        topicId: String(c.topicId || "unclassified"),
        content: String(c.content || "").slice(0, MAX_CHUNK_CONTENT_LEN),
        orderIndex: Number(c.orderIndex ?? idx),
        askedCount: 0,
        lastUsedMs: 0,
      };
      return { id: cid, ...chunkPayload };
    });

    // Dividir en lotes de <= 400 operaciones para respetar el límite de 500 de Firestore
    const firstSlice = savedChunks.slice(0, 399);
    const firstBatch = writeBatch(db);
    firstBatch.set(sourceFileDocRef(uid, subjectId, fileId), {
      ...sanitizedFile,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    for (const chk of firstSlice) {
      firstBatch.set(chunkDocRef(uid, subjectId, fileId, chk.id), {
        ...stripId(chk),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    await firstBatch.commit();

    for (let i = 399; i < savedChunks.length; i += 400) {
      const batch = writeBatch(db);
      for (const chk of savedChunks.slice(i, i + 400)) {
        batch.set(chunkDocRef(uid, subjectId, fileId, chk.id), {
          ...stripId(chk),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }

    if (savedChunks.length > 0) {
      setCachedChunks(uid, subjectId, fileId, savedChunks);
    }

    return { id: fileId, ...sanitizedFile, chunks: savedChunks };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateSourceFile(
  uid: string,
  subjectId: string,
  fileId: string,
  patch: Partial<SourceFileDoc>
): Promise<void> {
  const path = `users/${uid}/subjects/${subjectId}/sourceFiles/${fileId}`;
  try {
    await updateDoc(sourceFileDocRef(uid, subjectId, fileId), {
      ...stripId(patch),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function markChunksUsed(
  uid: string,
  subjectId: string,
  fileId: string,
  chunksToUpdate: SourceChunk[],
  totalCoveredCount: number
): Promise<void> {
  const path = `users/${uid}/subjects/${subjectId}/sourceFiles/${fileId}/chunks`;
  try {
    const now = Date.now();
    for (let i = 0; i < chunksToUpdate.length; i += 399) {
      const slice = chunksToUpdate.slice(i, i + 399);
      const batch = writeBatch(db);
      for (const c of slice) {
        batch.update(chunkDocRef(uid, subjectId, fileId, c.id), {
          askedCount: (c.askedCount || 0) + 1,
          lastUsedMs: now,
          updatedAt: serverTimestamp(),
        });
      }
      if (i + 399 >= chunksToUpdate.length) {
        batch.update(sourceFileDocRef(uid, subjectId, fileId), {
          coveredChunkCount: totalCoveredCount,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
    if (chunksToUpdate.length === 0) {
      await updateDoc(sourceFileDocRef(uid, subjectId, fileId), {
        coveredChunkCount: totalCoveredCount,
        updatedAt: serverTimestamp(),
      });
    } else {
      patchCachedChunksUsage(
        uid,
        subjectId,
        fileId,
        new Set(chunksToUpdate.map((c) => c.id)),
        now
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function resetFileChunksCoverage(
  uid: string,
  subjectId: string,
  fileId: string
): Promise<void> {
  const path = `users/${uid}/subjects/${subjectId}/sourceFiles/${fileId}/chunks`;
  try {
    const pageSize = 400;
    let lastDoc: QueryDocumentSnapshot<DocumentData> | null = null;
    while (true) {
      const q: Query<DocumentData> = lastDoc
        ? query(chunksCol(uid, subjectId, fileId), startAfter(lastDoc), limit(pageSize))
        : query(chunksCol(uid, subjectId, fileId), limit(pageSize));
      const cSnap = await getDocs(q);
      if (cSnap.empty) break;
      const batch = writeBatch(db);
      cSnap.docs.forEach((d) => {
        batch.update(d.ref, {
          askedCount: 0,
          lastUsedMs: 0,
          updatedAt: serverTimestamp(),
        });
      });
      await batch.commit();
      if (cSnap.docs.length < pageSize) break;
      lastDoc = cSnap.docs[cSnap.docs.length - 1];
    }
    await updateDoc(sourceFileDocRef(uid, subjectId, fileId), {
      coveredChunkCount: 0,
      updatedAt: serverTimestamp(),
    });
    resetCachedChunksUsage(uid, subjectId, fileId);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteSourceFileDeep(
  uid: string,
  subjectId: string,
  fileId: string
): Promise<void> {
  const path = `users/${uid}/subjects/${subjectId}/sourceFiles/${fileId}`;
  try {
    await deleteCollectionInBatches(chunksCol(uid, subjectId, fileId), 400);
    await deleteDoc(sourceFileDocRef(uid, subjectId, fileId));
    invalidateFileChunks(uid, subjectId, fileId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// =========================================================================
// Historial de exámenes
// =========================================================================

export async function createExamHistory(
  uid: string,
  subjectId: string,
  data: ExamHistoryDoc
): Promise<ExamHistory> {
  const id = makeId("hist");
  const path = `users/${uid}/subjects/${subjectId}/examHistory/${id}`;
  try {
    await setDoc(examHistoryDocRef(uid, subjectId, id), {
      ...stripId(data),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { id, ...data };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function clearExamHistory(
  uid: string,
  subjectId: string
): Promise<void> {
  const path = `users/${uid}/subjects/${subjectId}/examHistory`;
  try {
    await deleteCollectionInBatches(examHistoryCol(uid, subjectId), 400);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
