import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioCapture, captureAudio } from '@/lib/recording/audioCapture';
import type { listenToTrack } from '@/lib/recording/browserRecognition';
import type { RecordingSession } from '@/shared/recording';
import { RecordingController } from '@/lib/recording/recordingController';

const mocks = vi.hoisted(() => ({
  listRecordings: vi.fn(), acquireRecording: vi.fn(), renewRecording: vi.fn(), releaseRecording: vi.fn(),
  saveRecording: vi.fn(), removeRecording: vi.fn(), recordingAudio: vi.fn(), capture: vi.fn(), speech: vi.fn(), retry: vi.fn(),
}));
vi.mock('@/lib/recording/recordingStorage', () => mocks);
vi.mock('@/lib/recording/audioCapture', () => ({ captureAudio: mocks.capture }));
vi.mock('@/lib/recording/browserRecognition', () => ({ listenToTrack: mocks.speech }));
vi.mock('@/lib/recording/audioRetry', () => ({ retryAudio: mocks.retry }));

class LocalStorage {
  data = new Map<string, string>();
  get length() { return this.data.size; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  getItem(key: string) { return this.data.get(key) ?? null; }
  setItem(key: string, value: string) { this.data.set(key, value); }
  removeItem(key: string) { this.data.delete(key); }
}
let captureCallbacks: Parameters<typeof captureAudio>[0];
let speechCallbacks: Parameters<typeof listenToTrack>[1];
let stopped: ReturnType<typeof vi.fn>;
let instances: RecordingController[];
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date('2026-12-06T00:00:00Z'));
  vi.stubGlobal('localStorage', new LocalStorage());
  instances = [];
  mocks.listRecordings.mockResolvedValue([]);
  mocks.saveRecording.mockResolvedValue(undefined);
  mocks.acquireRecording.mockResolvedValue(undefined); mocks.renewRecording.mockResolvedValue(undefined);
  mocks.releaseRecording.mockResolvedValue(undefined); mocks.removeRecording.mockResolvedValue(undefined);
  mocks.recordingAudio.mockResolvedValue(new Blob(['audio']));
  stopped = vi.fn(async () => { await captureCallbacks.chunk(new Blob(['last audio chunk'])); });
  mocks.capture.mockImplementation(async callbacks => {
    captureCallbacks = callbacks;
    return { startedAt: performance.now(), mimeType: 'audio/webm', level: () => .1,
      stopInput: vi.fn(), stop: stopped, track: {}, stream: {} } as unknown as AudioCapture;
  });
  mocks.speech.mockImplementation((_track, callbacks) => {
    speechCallbacks = callbacks;
    return { stop: vi.fn(async () => {}) };
  });
});
afterEach(async () => {
  for (const instance of instances) await instance.dispose();
  vi.useRealTimers(); vi.unstubAllGlobals();
});
async function controller() {
  const instance = new RecordingController('user-a', vi.fn()); instances.push(instance);
  await instance.initialize(); return instance;
}
describe('product recording controller', () => {
  it('serializes pause and finish, finalizes the last chunk once, and excludes paused time', async () => {
    const instance = await controller(); await instance.resume();
    speechCallbacks.text('第一段');
    await vi.advanceTimersByTimeAsync(1500);
    await Promise.all([instance.pause(), instance.finish(), instance.finish()]);
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(instance.state.session.segments[0]).toMatchObject({ finalized: true, chunkCount: 1, capturedMs: 1500 });
    await vi.advanceTimersByTimeAsync(20000);
    expect(instance.state.elapsedMs).toBe(1500);
    await instance.resume(); speechCallbacks.text('第二段');
    await vi.advanceTimersByTimeAsync(500); await instance.finish();
    expect(instance.state.session.capturedMs).toBe(2000);
    expect(instance.state.session.editorText).toBe('第一段第二段');
  });
  it('keeps edits authoritative while retrying and requires explicit candidate acceptance', async () => {
    const instance = await controller(); await instance.resume(); speechCallbacks.text('原识别稿'); await instance.finish();
    let resolve!: (value: string) => void;
    mocks.retry.mockImplementation(() => new Promise<string>(done => { resolve = done; }));
    const work = instance.retry();
    await vi.waitFor(() => expect(mocks.retry).toHaveBeenCalled());
    instance.edit('人工修改稿'); resolve('重新识别候选'); await work;
    expect(instance.state.session.editorText).toBe('人工修改稿');
    expect(instance.state.candidate).toBe('重新识别候选');
    instance.useCandidate(); expect(instance.state.session.editorText).toBe('重新识别候选');
  });
  it('freezes one exact source snapshot without replacing the text editor pointer', async () => {
    const instance = await controller();
    localStorage.setItem('aha-v3:user-a:active', 'text-editor-id');
    instance.edit('  确认文字\n');
    const first = await instance.freeze();
    instance.edit('冻结之后不应修改');
    expect(await instance.freeze()).toEqual(first);
    expect(first).toMatchObject({ text: '  确认文字\n', fromVoice: true, submitted: true });
    expect(localStorage.getItem('aha-v3:user-a:active')).toBe('text-editor-id');
    expect(instance.state.session.editorText).toBe(first.text);
  });
  it('restores cumulative time and text without opening the microphone', async () => {
    const seed = await controller(); instanceSnapshot();
    function instanceSnapshot() {
      const saved: RecordingSession = structuredClone(seed.state.session);
      saved.capturedMs = 12345; saved.editorText = '恢复原稿';
      mocks.listRecordings.mockResolvedValue([saved]);
    }
    const recovered = await controller();
    expect(recovered.state).toMatchObject({ capture: 'review', elapsedMs: 12345, recovered: true });
    expect(mocks.capture).not.toHaveBeenCalled();
  });
});
