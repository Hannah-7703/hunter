import type { LocalDraft } from '@/lib/draftStorage';

export const RECORDING_LIMIT_MS = 600_000;
export const RECORDING_TTL_MS = 24 * 60 * 60 * 1000;
export const RECORDING_SESSION_BYTES = 64 * 1024 * 1024;
export const RECORDING_TOTAL_BYTES = 128 * 1024 * 1024;
export const RECORDING_LEASE_MS = 15_000;
export const RECORDING_RENEW_MS = 5_000;
export const RECORDING_RETRY_WINDOW_SECONDS = 20;

export type CapturePhase = 'idle' | 'requesting_permission' | 'recording' | 'stopping_segment' | 'paused' | 'review' | 'capture_error';
export type RecognitionPhase = 'idle' | 'listening' | 'restarting' | 'interrupted' | 'retrying' | 'ready';
export type RecordingSubmissionPhase = 'unsubmitted' | 'frozen' | 'accepting' | 'accepted';
export type RecordingErrorCode = 'PERMISSION_DENIED' | 'DEVICE_UNAVAILABLE' | 'CAPTURE_FAILED' | 'STORAGE_FAILED'
  | 'STORAGE_LIMIT' | 'LEASE_LOST' | 'EXPIRED' | 'DECODE_FAILED' | 'RECOGNITION_INTERRUPTED' | 'AUDIO_RETRY_INCOMPLETE';

export interface RecordingSegment {
  id: string;
  ordinal: number;
  mimeType: string;
  capturedMs: number;
  finalized: boolean;
  chunkCount: number;
  byteLength: number;
  finalText: string;
  interimText: string;
  retryWindows?: { offset: number; duration: number; text: string }[];
}

export interface RecordingSession {
  schemaVersion: 1;
  userId: string;
  recordingId: string;
  operationId: string;
  createdAt: number;
  lastUserActivityAt: number;
  expiresAt: number;
  capturedMs: number;
  revision: number;
  editorRevision: number;
  editorText: string;
  segments: RecordingSegment[];
  submission: RecordingSubmissionPhase;
  submittedSnapshot?: LocalDraft & { fromVoice: true; submitted: true };
  acceptedNoteId?: string;
  lastError?: RecordingErrorCode;
}

export interface RecordingLease {
  userId: string;
  recordingId: string;
  ownerToken: string;
  expiresAt: number;
}

export function createRecordingSession(userId: string, recordingId: string, operationId: string, now: number): RecordingSession {
  return { schemaVersion: 1, userId, recordingId, operationId, createdAt: now, lastUserActivityAt: now,
    expiresAt: now + RECORDING_TTL_MS, capturedMs: 0, revision: 0, editorRevision: 0,
    editorText: '', segments: [], submission: 'unsubmitted' };
}

export function touchRecording(session: RecordingSession, now: number): RecordingSession {
  if (session.expiresAt <= now) throw new Error('EXPIRED');
  return { ...session, lastUserActivityAt: now, expiresAt: now + RECORDING_TTL_MS };
}

export function recordingBytes(session: RecordingSession): number {
  return session.segments.reduce((sum, segment) => sum + segment.byteLength, 0);
}

export function ownsRecording(lease: RecordingLease | undefined, userId: string, recordingId: string, ownerToken: string, now: number): boolean {
  return !!lease && lease.userId === userId && lease.recordingId === recordingId && lease.ownerToken === ownerToken && lease.expiresAt > now;
}
