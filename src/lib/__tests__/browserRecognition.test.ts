import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listenToTrack, type BrowserRecognition } from '@/lib/recording/browserRecognition';

const sessions: Speech[] = [];
let starts = true;
class Speech implements BrowserRecognition {
  lang = ''; continuous = false; interimResults = false;
  onresult: BrowserRecognition['onresult'] = null;
  onerror: BrowserRecognition['onerror'] = null;
  onstart: BrowserRecognition['onstart'] = null;
  onend: BrowserRecognition['onend'] = null;
  constructor() { sessions.push(this); }
  start() { if (starts) this.onstart?.(); }
  stop() { this.onend?.(); }
  abort() { this.onend?.(); }
}
let listener: ReturnType<typeof listenToTrack> | undefined;
const callbacks = () => ({ text: vi.fn(), interim: vi.fn(), interrupted: vi.fn(), ready: vi.fn(), restarting: vi.fn() });
function listen(calls: ReturnType<typeof callbacks>) {
  const track = { readyState: 'live', clone: () => ({ stop: vi.fn() }) } as unknown as MediaStreamTrack;
  return listener = listenToTrack(track, calls);
}
beforeEach(() => { vi.useFakeTimers(); sessions.length = 0; starts = true; vi.stubGlobal('window', { SpeechRecognition: Speech }); });
afterEach(async () => { await listener?.stop(); listener = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('live recording recognition recovery', () => {
  it('replaces provisional text and appends final text once across sessions', async () => {
    const calls = callbacks(); listen(calls);
    sessions[0].onresult?.({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: '临时' } }] });
    expect(calls.text).toHaveBeenLastCalledWith(''); expect(calls.interim).toHaveBeenLastCalledWith('临时');
    sessions[0].onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: '第一句' } }] });
    expect(calls.text).toHaveBeenLastCalledWith('第一句'); expect(calls.interim).toHaveBeenLastCalledWith('');
    sessions[0].onend?.(); await vi.advanceTimersByTimeAsync(500);
    sessions[1].onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: '第二句' } }] });
    expect(calls.text).toHaveBeenLastCalledWith('第一句第二句');
  });
  it('does not exhaust recovery or warn on repeated silence', async () => {
    const calls = callbacks(); listen(calls);
    for (let i = 0; i < 6; i++) {
      sessions.at(-1)!.onerror?.({ error: 'no-speech' }); sessions.at(-1)!.onend?.();
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(sessions).toHaveLength(7); expect(calls.interrupted).not.toHaveBeenCalled();
  });
  it('recovers transient errors silently but reports exhausted retries', async () => {
    const calls = callbacks(); listen(calls);
    for (const delay of [500, 1500, 3000]) {
      sessions.at(-1)!.onerror?.({ error: 'network' }); sessions.at(-1)!.onend?.();
      expect(calls.interrupted).not.toHaveBeenCalled(); await vi.advanceTimersByTimeAsync(delay);
    }
    sessions.at(-1)!.onerror?.({ error: 'network' }); sessions.at(-1)!.onend?.();
    expect(calls.interrupted).toHaveBeenCalledTimes(1);
  });
  it('bounds startup waits and recovers if onend never arrives', async () => {
    const calls = callbacks(); starts = false; listen(calls);
    await vi.advanceTimersByTimeAsync(5500); expect(sessions).toHaveLength(2);
    starts = true; sessions[1].onerror?.({ error: 'network' });
    await vi.advanceTimersByTimeAsync(2500); expect(sessions).toHaveLength(3);
    expect(calls.ready).toHaveBeenCalledTimes(1); expect(calls.interrupted).not.toHaveBeenCalled();
  });
  it('does not restart after deliberate stop and rejects terminal permission failure', async () => {
    const calls = callbacks(); listen(calls);
    sessions[0].onerror?.({ error: 'not-allowed' }); sessions[0].onend?.();
    expect(calls.interrupted).toHaveBeenCalledTimes(1);
    await listener!.stop(); await vi.advanceTimersByTimeAsync(10000); expect(sessions).toHaveLength(1);
  });
});
