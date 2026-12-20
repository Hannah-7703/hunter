import { createRecordingSession, touchRecording, RECORDING_LIMIT_MS, RECORDING_RENEW_MS,
  type RecordingSession, type CapturePhase, type RecognitionPhase } from '@/shared/recording';
import { enqueueSubmittedDraft, restorePendingDrafts } from '@/lib/draftStorage';
import { parseSubmitNote } from '@/shared/noteOperation';
import * as storage from './recordingStorage';
import { captureAudio, type AudioCapture } from './audioCapture';
import { listenToTrack } from './browserRecognition';
import { retryAudio } from './audioRetry';
import { withDeadline } from './deadline';

export interface RecordingView {
  session: RecordingSession; capture: CapturePhase; recognition: RecognitionPhase;
  elapsedMs: number; level: number; issue: string; candidate: string | null;
  progress: string; recovered: boolean;
  interim: string; recognitionIssue: string;
}
export class RecordingController {
  private owner = crypto.randomUUID();
  private generation = 0;
  private disposed = false;
  private audio: AudioCapture | null = null;
  private speech: ReturnType<typeof listenToTrack> | null = null;
  private stopping: Promise<void> | null = null;
  private starting: Promise<void> | null = null;
  private writes: Promise<void> = Promise.resolve();
  private retryAbort: AbortController | null = null;
  private retryWork: Promise<void> | null = null;
  private candidates = new Map<string, string>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private renew: ReturnType<typeof setInterval> | undefined;
  private editTimer: ReturnType<typeof setTimeout> | undefined;
  private reviewRequested = false;
  private runningBaseMs = 0;
  private saveFailed = false;
  private view: RecordingView;
  constructor(private userId: string, private changed: (view: RecordingView) => void) {
    this.view = { session: createRecordingSession(userId, crypto.randomUUID(), crypto.randomUUID(), Date.now()),
      capture: 'idle', recognition: 'idle', elapsedMs: 0, level: 0, issue: '', candidate: null, progress: '', recovered: false,
      interim: '', recognitionIssue: '' };
  }
  get state() { return this.view; }
  private publish() { if (!this.disposed) this.changed({ ...this.view, session: structuredClone(this.view.session) }); }
  private fail(error: unknown) {
    this.saveFailed = true;
    const code = error instanceof Error ? error.message : '';
    this.view.issue = code === 'LEASE_LOST' ? '另一页面正在操作这段录音，请关闭其他录音页面后重试。'
      : code === 'EXPIRED' ? '这段未提交录音已过期。请保留当前可见文字，重新开始。'
      : code.includes('TIMEOUT') ? '录音收尾或保存超时，尚未确认音频完整保存。请保持页面打开并保留可见文字。'
      : '本机录音暂存失败，请保持页面打开；不能保证刷新后恢复。';
    this.publish();
    if (this.audio) void this.pause();
  }
  private save(chunk?: { segmentId: string; sequence: number; blob: Blob }): Promise<void> {
    this.view.session.revision++;
    const snapshot = structuredClone(this.view.session);
    const task = this.writes.then(() => withDeadline(storage.saveRecording(snapshot, this.owner, chunk), 10000, 'STORAGE_TIMEOUT'));
    this.writes = task;
    void task.catch(error => this.fail(error));
    return task;
  }
  private touch() { this.view.session = touchRecording(this.view.session, Date.now()); }
  async initialize() {
    const sessions = await storage.listRecordings(this.userId);
    const pending = restorePendingDrafts(localStorage, this.userId);
    for (const session of sessions) {
      if (session.submission === 'accepted' && session.acceptedNoteId) await storage.removeRecording(session, undefined, session.acceptedNoteId);
      else if (session.expiresAt <= Date.now() && session.submission === 'unsubmitted' && !pending.some(item => item.operationId === session.operationId)) await storage.removeRecording(session);
    }
    const recover = sessions.find(session => session.submission === 'unsubmitted' && session.expiresAt > Date.now() && !pending.some(item => item.operationId === session.operationId));
    if (recover) {
      this.view.session = recover; this.view.recovered = true; this.view.capture = 'review';
      this.view.elapsedMs = recover.capturedMs;
      this.view.issue = '发现未提交的录音记录。已恢复落盘文字；未完成的音频段可能无法重试。';
    }
    if (this.disposed) return;
    await storage.acquireRecording(this.view.session, this.owner);
    if (this.disposed) { await storage.releaseRecording(this.view.session, this.owner); return; }
    await this.save();
    if (this.disposed) { await storage.releaseRecording(this.view.session, this.owner); return; }
    this.publish();
    this.renew = setInterval(() => {
      void storage.renewRecording(this.view.session, this.owner).catch(error => this.fail(error));
    }, RECORDING_RENEW_MS);
    this.timer = setInterval(() => {
      this.view.elapsedMs = this.audio ? this.runningBaseMs + performance.now() - this.audio.startedAt : this.view.session.capturedMs;
      this.view.level = this.audio?.level() ?? 0;
      if (this.view.session.expiresAt <= Date.now() && this.view.session.submission === 'unsubmitted') this.fail(new Error('EXPIRED'));
      if (this.audio && this.view.elapsedMs >= RECORDING_LIMIT_MS) void this.finish();
      this.publish();
    }, 200);
  }
  resume(): Promise<void> {
    if (this.starting) return this.starting;
    if (this.saveFailed || this.disposed || this.audio || this.stopping || this.retryWork || this.view.session.submission !== 'unsubmitted' || this.view.session.capturedMs >= RECORDING_LIMIT_MS) return Promise.resolve();
    const token = ++this.generation;
    this.reviewRequested = false;
    this.view.capture = 'requesting_permission'; this.view.issue = ''; this.publish();
    this.view.recognitionIssue = ''; this.view.interim = '';
    this.starting = (async () => {
      try {
        this.touch(); await this.save();
        if (token !== this.generation || this.disposed) return;
        const segment = { id: crypto.randomUUID(), ordinal: this.view.session.segments.length, mimeType: '', capturedMs: 0,
          finalized: false, chunkCount: 0, byteLength: 0, finalText: '', interimText: '' };
        const base = this.view.session.editorText;
        this.runningBaseMs = this.view.session.capturedMs;
        const audio = await captureAudio({
          cancelled: () => token !== this.generation || this.disposed,
          failure: () => { this.view.issue = '采集设备或音频暂存中断，请保持页面打开并检查设备。'; this.publish(); if (this.audio) void this.pause(); },
          recognitionFailure: () => {
            if (token !== this.generation || this.disposed) return;
            this.view.recognition = 'interrupted';
            this.view.recognitionIssue = '实时转写已暂停，音频仍在录制。请暂停后检查文字，或完成录音后重新识别。'; this.publish();
          },
          chunk: async blob => {
            if (token !== this.generation) return;
            const sequence = segment.chunkCount++;
            segment.byteLength += blob.size;
            if (this.audio) {
              segment.capturedMs = performance.now() - this.audio.startedAt;
              this.view.session.capturedMs = this.runningBaseMs + segment.capturedMs;
            }
            await this.save({ segmentId: segment.id, sequence, blob });
          },
        });
        segment.mimeType = audio.mimeType;
        this.view.session.segments.push(segment);
        this.audio = audio;
        this.view.capture = 'recording'; this.view.recognition = 'listening';
        try {
          this.speech = listenToTrack(audio.track, {
            ready: () => { if (token === this.generation) { this.view.recognition = 'listening'; this.view.recognitionIssue = ''; this.publish(); } },
            restarting: () => { if (token === this.generation) { this.view.recognition = 'restarting'; this.publish(); } },
            interim: text => { if (token === this.generation) { this.view.interim = text; this.publish(); } },
            text: text => {
              if (token !== this.generation || this.disposed) return;
              if (segment.finalText !== text) {
                segment.finalText = text;
                this.view.session.editorText = base + text;
                void this.save(); this.publish();
              }
            },
            interrupted: () => {
              if (token !== this.generation || this.disposed) return;
              this.view.recognition = 'interrupted';
              this.view.recognitionIssue = '实时转写已停止，音频仍在录制。请暂停后检查文字，或完成录音后重新识别。'; this.publish();
            },
          });
        } catch { this.view.recognition = 'interrupted'; this.view.recognitionIssue = '实时转写未能启动，音频仍在录制。可完成录音后重新识别。'; }
        await this.save(); this.publish();
      } catch (error) {
        if (token !== this.generation || this.disposed) return;
        this.view.capture = 'capture_error';
        this.view.issue = error instanceof DOMException && error.name === 'NotAllowedError' ? '麦克风权限被拒绝，请在浏览器设置中允许麦克风后继续。' : '录音未能启动，请检查麦克风和本机存储。';
        this.publish();
      } finally { this.starting = null; }
    })();
    return this.starting;
  }
  pause(): Promise<void> {
    if (this.stopping) return this.stopping;
    if (!this.audio) {
      if (this.starting) this.generation++;
      this.view.capture = this.reviewRequested ? 'review' : 'paused'; this.publish(); return Promise.resolve();
    }
    const audio = this.audio; this.audio = null;
    const segment = this.view.session.segments.at(-1)!;
    segment.capturedMs = performance.now() - audio.startedAt;
    this.view.session.capturedMs = this.runningBaseMs + segment.capturedMs;
    this.view.capture = 'stopping_segment'; this.publish();
    this.stopping = (async () => {
      try {
        const speech = this.speech?.stop(); this.speech = null;
        audio.stopInput();
        await withDeadline(Promise.all([audio.stop(), speech]), 15000, 'CAPTURE_STOP_TIMEOUT');
        segment.finalized = true;
        this.touch(); await this.save();
      } catch (error) { segment.finalized = false; this.fail(error); }
      finally {
        this.generation++; this.stopping = null; this.view.level = 0;
        this.view.interim = ''; this.view.recognitionIssue = ''; this.view.recognition = 'ready';
        this.view.elapsedMs = this.view.session.capturedMs;
        this.view.capture = this.reviewRequested ? 'review' : 'paused'; this.publish();
      }
    })();
    return this.stopping;
  }
  async finish() { this.reviewRequested = true; await this.pause(); this.view.capture = 'review'; this.publish(); }
  edit(text: string) {
    if (this.audio || this.stopping || this.starting || this.view.session.submission !== 'unsubmitted') return;
    this.touch(); this.view.session.editorRevision++; this.view.session.editorText = text;
    clearTimeout(this.editTimer); this.editTimer = setTimeout(() => { void this.save(); }, 300); this.publish();
  }
  async retry(force = false) {
    if (this.retryWork || this.view.session.submission !== 'unsubmitted') return;
    await this.finish();
    if (force) {
      this.candidates.clear();
      for (const segment of this.view.session.segments) segment.retryWindows = [];
    }
    this.touch(); await this.save();
    const abort = new AbortController(); this.retryAbort = abort;
    const token = ++this.generation;
    this.view.recognition = 'retrying'; this.view.candidate = null; this.view.issue = ''; this.publish();
    this.retryWork = (async () => {
      try {
        const segments = this.view.session.segments;
        for (let index = 0; index < segments.length; index++) {
          const segment = segments[index];
          abort.signal.throwIfAborted();
          if (!segment.finalized) throw new Error('DECODE_FAILED');
          if (!this.candidates.has(segment.id)) {
            const blob = await storage.recordingAudio(this.view.session, segment.id);
            const text = await retryAudio(blob, abort.signal, (seconds, total) => {
              this.view.progress = `正在处理第 ${index + 1}/${segments.length} 段，已完成 ${Math.floor(seconds)}/${Math.ceil(total)} 秒；已成功的窗口会直接复用`; this.publish();
            }, {
              windows: segment.retryWindows ?? [],
              save: async window => {
                if (token !== this.generation || abort.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
                segment.retryWindows = [...(segment.retryWindows ?? []).filter(item => item.offset !== window.offset), window].sort((a, b) => a.offset - b.offset);
                await this.save();
              },
            });
            this.candidates.set(segment.id, text);
          }
        }
        if (token !== this.generation) return;
        this.view.candidate = segments.map(segment => this.candidates.get(segment.id) ?? '').join('');
        this.view.issue = '';
      } catch (error) {
        if (!abort.signal.aborted) this.view.issue = error instanceof Error && error.message === 'DECODE_FAILED'
          ? '部分音频未完成或无法解码，已保留当前文字和其他音频。' : '缓存识别未完成，录音和当前文字仍保留，可再次重试。';
      } finally {
        this.view.recognition = 'ready'; this.view.progress = ''; this.retryWork = null; this.retryAbort = null; this.publish();
      }
    })();
    await this.retryWork;
  }
  cancelRetry() { this.retryAbort?.abort(); }
  useCandidate() { if (this.view.candidate !== null) { this.edit(this.view.candidate); this.view.candidate = null; this.publish(); } }
  keepText() { this.view.candidate = null; this.publish(); }
  async freeze() {
    this.cancelRetry(); await this.retryWork; await this.finish();
    if (this.saveFailed) throw new Error('STORAGE_FAILED');
    clearTimeout(this.editTimer);
    const session = this.view.session;
    if (session.submittedSnapshot) return session.submittedSnapshot;
    parseSubmitNote({ operationId: session.operationId, content: session.editorText, fromVoice: true });
    await this.save();
    const snapshot = { operationId: session.operationId, text: session.editorText, fromVoice: true as const, submitted: true as const };
    if (!enqueueSubmittedDraft(localStorage, this.userId, snapshot)) throw new Error('QUEUE_FAILED');
    session.submittedSnapshot = snapshot; session.submission = 'frozen';
    await this.save(); this.publish();
    return snapshot;
  }
  async discard() { this.cancelRetry(); await this.retryWork; await this.finish(); await this.writes; await storage.removeRecording(this.view.session, this.owner); }
  async dispose() {
    if (this.disposed) return;
    this.disposed = true; this.cancelRetry(); clearTimeout(this.editTimer); clearInterval(this.timer); clearInterval(this.renew);
    await this.pause(); await this.retryWork;
    await this.writes.catch(() => {});
    await storage.releaseRecording(this.view.session, this.owner).catch(() => {});
  }
}
