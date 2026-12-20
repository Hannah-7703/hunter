import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { isDigitalSilence, retryAudio } from '@/lib/recording/audioRetry';
import type { BrowserRecognition } from '@/lib/recording/browserRecognition';

const recognizers: BrowserRecognition[] = [];
let offsetNow = 0;
let failureOffset: number | undefined;
let starts: number[];
let closes: number;
class Speech implements BrowserRecognition {
  lang = ''; continuous = false; interimResults = false;
  onresult: BrowserRecognition['onresult'] = null;
  onerror: BrowserRecognition['onerror'] = null;
  onstart: BrowserRecognition['onstart'] = null;
  onend: BrowserRecognition['onend'] = null;
  constructor() { recognizers.push(this); }
  start() { queueMicrotask(() => this.onstart?.()); }
  stop() {
    this.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: `[${offsetNow}]` } }] });
    this.onend?.();
  }
  abort() {}
}
class Source {
  buffer: unknown;
  onended: (() => void) | null = null;
  connect() {}
  disconnect() {}
  stop() {}
  start(when: number, offset: number) {
    void when; offsetNow = offset; starts.push(offset);
    queueMicrotask(() => {
      if (offset === failureOffset) recognizers.at(-1)?.onerror?.({ error: 'network' });
      else this.onended?.();
    });
  }
}
class Context {
  async resume() {}
  async close() { closes++; }
  async decodeAudioData() { return { duration: 45 }; }
  createBufferSource() { return new Source(); }
  createMediaStreamDestination() {
    return { channelCount: 2, channelCountMode: 'max', disconnect() {}, stream: { getAudioTracks: () => [{ stop() {} }] } };
  }
}
beforeEach(() => {
  starts = []; closes = 0; failureOffset = undefined; recognizers.length = 0;
  vi.stubGlobal('window', { SpeechRecognition: Speech }); vi.stubGlobal('AudioContext', Context);
});
afterEach(() => vi.unstubAllGlobals());
describe('durable audio retry checkpoints', () => {
  it('distinguishes exact silence from quiet speech and checks every channel and the full window', () => {
    const left = new Float32Array(40), right = new Float32Array(40);
    const buffer = { numberOfChannels: 2, sampleRate: 2, getChannelData: (channel: number) => channel ? right : left } as AudioBuffer;
    expect(isDigitalSilence(buffer, 0, 20)).toBe(true);
    right[39] = .000001; expect(isDigitalSilence(buffer, 0, 20)).toBe(false);
    expect(isDigitalSilence(buffer, 0, 10)).toBe(true);
  });
  it('resumes after a failed window without replaying successful audio', async () => {
    const windows: { offset: number; duration: number; text: string }[] = [];
    const checkpoints = { windows, save: async (window: typeof windows[number]) => { windows.push(window); } };
    failureOffset = 20;
    await expect(retryAudio(new Blob(['fixture']), new AbortController().signal, vi.fn(), checkpoints)).rejects.toThrow('AUDIO_RETRY_INCOMPLETE');
    expect(windows).toEqual([{ offset: 0, duration: 20, text: '[0]' }]);
    failureOffset = undefined;
    expect(await retryAudio(new Blob(['fixture']), new AbortController().signal, vi.fn(), checkpoints)).toBe('[0][20][40]');
    expect(starts).toEqual([0, 20, 20, 40]);
    expect(closes).toBe(2);
  });
  it('reuses persisted windows after reopening and rejects mismatched boundary checkpoints', async () => {
    const windows = [{ offset: 0, duration: 20, text: '旧首句' }, { offset: 20, duration: 20, text: '旧中句' }, { offset: 40, duration: 4, text: '错误尾窗' }];
    const save = vi.fn(async () => {});
    const text = await retryAudio(new Blob(['fixture']), new AbortController().signal, vi.fn(), { windows, save });
    expect(text).toBe('旧首句旧中句[40]');
    expect(starts).toEqual([40]);
    expect(save).toHaveBeenCalledWith({ offset: 40, duration: 5, text: '[40]' });
  });
});
