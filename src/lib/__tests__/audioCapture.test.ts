import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureAudio, type AudioCapture } from '@/lib/recording/audioCapture';

let input: { onended: (() => void) | null; stop: ReturnType<typeof vi.fn> };
let capture: AudioCapture | undefined;
class Context {
  static instances: Context[] = [];
  state = 'running'; onstatechange: (() => void) | null = null;
  resume = vi.fn(async () => { this.state = 'running'; this.onstatechange?.(); });
  close = vi.fn(async () => { this.state = 'closed'; });
  constructor() { Context.instances.push(this); }
  createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  createMediaStreamDestination() { return { channelCount: 1, channelCountMode: 'explicit', stream: { getAudioTracks: () => [{ stop() {} }], getTracks: () => [{ stop() {} }] } }; }
  createAnalyser() { return { fftSize: 256, getByteTimeDomainData: (samples: Uint8Array) => samples.fill(128) }; }
}
class Recorder {
  static instances: Recorder[] = [];
  static isTypeSupported() { return true; }
  state = 'inactive'; mimeType = 'audio/webm';
  onstop: (() => void) | null = null; onerror: (() => void) | null = null;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  constructor() { Recorder.instances.push(this); }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['tail']) }); this.onstop?.(); }
}
beforeEach(() => {
  vi.useFakeTimers(); Context.instances = []; Recorder.instances = []; input = { onended: null, stop: vi.fn() };
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getAudioTracks: () => [input], getTracks: () => [input] }) } });
  vi.stubGlobal('AudioContext', Context); vi.stubGlobal('MediaRecorder', Recorder);
});
afterEach(async () => { await capture?.stop().catch(() => {}); capture = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('recording capture lifecycle', () => {
  it('reports an unexpected stop but not a deliberate stop, and drains the final chunk', async () => {
    const callbacks = { cancelled: () => false, chunk: vi.fn(async () => {}), failure: vi.fn() };
    capture = await captureAudio(callbacks);
    const recorder = Recorder.instances.at(-1)!;
    recorder.state = 'inactive'; recorder.onstop?.();
    expect(callbacks.failure).toHaveBeenCalledTimes(1);
    await capture.stop(); expect(callbacks.failure).toHaveBeenCalledTimes(1);
    capture = await captureAudio(callbacks); await capture.stop();
    expect(callbacks.failure).toHaveBeenCalledTimes(1); expect(callbacks.chunk).toHaveBeenCalledTimes(1);
    expect(input.stop).toHaveBeenCalled();
  });
  it('recovers the speech audio context without reporting a capture failure', async () => {
    const callbacks = { cancelled: () => false, chunk: vi.fn(async () => {}), failure: vi.fn(), recognitionFailure: vi.fn() };
    capture = await captureAudio(callbacks);
    const context = Context.instances.at(-1)!, recorder = Recorder.instances.at(-1)!;
    context.state = 'suspended'; context.onstatechange?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(context.state).toBe('running'); expect(callbacks.recognitionFailure).not.toHaveBeenCalled();
    context.resume.mockRejectedValueOnce(new Error('blocked')); context.state = 'suspended'; context.onstatechange?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(callbacks.recognitionFailure).toHaveBeenCalledTimes(1);
    expect(callbacks.failure).not.toHaveBeenCalled(); expect(recorder.state).toBe('recording');
  });
  it('bounds a missing recorder stop event and closes input instead of waiting forever', async () => {
    capture = await captureAudio({ cancelled: () => false, chunk: vi.fn(async () => {}), failure: vi.fn() });
    const context = Context.instances.at(-1)!, recorder = Recorder.instances.at(-1)!;
    recorder.stop = () => { recorder.state = 'inactive'; };
    const stop = capture.stop(); const rejected = expect(stop).rejects.toThrow('CAPTURE_STOP_TIMEOUT');
    await vi.advanceTimersByTimeAsync(8000); await rejected;
    expect(input.stop).toHaveBeenCalled(); expect(context.close).toHaveBeenCalled();
  });
});
