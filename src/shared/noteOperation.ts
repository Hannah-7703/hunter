import type { EmotionInsight, KeyPoint } from './domain';
import { isKeyPointType } from './keyPointTypes';

export const OPERATION_STAGES = ['pending', 'organized', 'classified', 'nodes_saved', 'completed', 'invalid'] as const;
export type OperationStage = typeof OPERATION_STAGES[number];
export type ProcessingStage = Exclude<OperationStage, 'completed' | 'invalid'>;
export const MAX_AUTOMATIC_RETRIES = 3;
export const MAX_INPUT_LENGTH = 12000;

export interface SubmitNoteInput { operationId: string; content: string; fromVoice: boolean }
// Public DTO intentionally omits raw input, prompts, intermediate results and lease tokens.
export interface NoteOperationStatus {
  operationId: string;
  noteId: string;
  stage: OperationStage;
  version: number;
  failedStage: ProcessingStage | null;
  errorCode: string | null;
  retryCount: number;
  nextRetryAt: string | null;
  clusterOutcome?: 'grouped' | 'ungrouped' | 'not_needed' | null;
}
export type OrganizedResult =
  | { hasSubstance: false }
  | { hasSubstance: true; title: string; cleanedOriginal: string; keyPoints: KeyPoint[]; emotionInsight: EmotionInsight | null };

export class OperationInputError extends Error {
  constructor(readonly code: 'INVALID_INPUT' | 'AI_INVALID_RESPONSE') { super(code); }
}
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isOperationId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);

export function parseSubmitNote(value: unknown): SubmitNoteInput {
  if (!record(value) || Object.keys(value).some(k => !['operationId', 'content', 'fromVoice'].includes(k)) ||
    !isOperationId(value.operationId) || typeof value.content !== 'string' || value.content.length > MAX_INPUT_LENGTH ||
    !/[\p{L}\p{N}]/u.test(value.content) ||
    /^[嗯呃额啊唔哦噢呐喔哎唉欸]+$/u.test(value.content.replace(/[\p{P}\s]/gu, '')) ||
    (value.fromVoice !== undefined && typeof value.fromVoice !== 'boolean')) {
    throw new OperationInputError('INVALID_INPUT');
  }
  // Preserve whitespace in the actual submission; normalization belongs to cleanedOriginal.
  return { operationId: value.operationId.toLowerCase(), content: value.content, fromVoice: value.fromVoice === true };
}

export function parseOrganizedResult(value: unknown, operationId: string, requireType = false): OrganizedResult {
  const fail = (): never => { throw new OperationInputError('AI_INVALID_RESPONSE'); };
  if (!isOperationId(operationId) || !record(value) || typeof value.hasSubstance !== 'boolean') return fail();
  if (!value.hasSubstance) return { hasSubstance: false };
  const text = (v: unknown, max: number): string => {
    if (typeof v !== 'string' || !v.trim() || Array.from(v.trim()).length > max) return fail();
    return v.trim();
  };
  const title = text(value.title, 80);
  const cleanedOriginal = text(value.cleanedOriginal, MAX_INPUT_LENGTH);
  if (!Array.isArray(value.keyPoints) || value.keyPoints.length < 1 || value.keyPoints.length > 20) return fail();
  const keyPoints = value.keyPoints.map((item, index) => {
    if (!record(item)) return fail();
    const type = item.type;
    if ((requireType || type !== undefined) && !isKeyPointType(type)) return fail();
    return { id: `${operationId.toLowerCase()}:kp:${index}`, summary: text(item.summary, 120), detail: text(item.detail, 4000),
      ...(isKeyPointType(type) ? { type } : {}) };
  });
  let emotionInsight: EmotionInsight | null = null;
  const emotion = value.emotionInsight;
  if (!record(emotion) || typeof emotion.present !== 'boolean' || !['positive', 'negative', 'neutral'].includes(String(emotion.valence))) return fail();
  if (emotion.present) {
    emotionInsight = { id: `${operationId.toLowerCase()}:emotion`, present: true, valence: emotion.valence as EmotionInsight['valence'], summary: text(emotion.summary, 120), detail: text(emotion.detail, 4000) };
  } else if (emotion.valence !== 'neutral') return fail();
  return { hasSubstance: true, title, cleanedOriginal, keyPoints, emotionInsight };
}
