import { describe, expect, it, vi } from 'vitest';
import { replayWindows, restartBudget, resultAccumulator, createSharedRecognitionInput } from '../../../scripts/recording-g0/policy.mjs';

const result = (text: string, isFinal: boolean) => ({ 0: { transcript: text }, isFinal });

describe('G0 shared recognition audio ownership', () => {
  function fixture(failResume = false) {
    const rawStop = vi.fn(), branchStop = vi.fn();
    const rawStream = { getTracks: () => [{ stop: rawStop }] };
    const branch = { stop: branchStop };
    const destination = { channelCount: 2, channelCountMode: 'max', channelInterpretation: 'speakers',
      stream: { getTracks: () => [branch], getAudioTracks: () => [branch] }, disconnect: vi.fn() };
    const source = { connect: vi.fn(), disconnect: vi.fn() };
    const close = vi.fn(async () => {}), sourceFactory = vi.fn(() => source);
    const options: unknown[] = [];
    class MockContext {
      constructor(option: unknown) { options.push(option); }
      createMediaStreamSource = sourceFactory;
      createMediaStreamDestination = () => destination;
      resume = async () => { if (failResume) throw new Error('MOCK_RESUME_FAILURE'); };
      close = close;
    }
    return { rawStream, rawStop, branchStop, branch, destination, source, sourceFactory, close, options, MockContext };
  }

  it('shares the original recording stream while only converting the recognition branch', async () => {
    const f = fixture();
    const input = await createSharedRecognitionInput(f.rawStream, f.MockContext);
    expect(f.options).toEqual([{ sampleRate: 16000 }]);
    expect(f.sourceFactory).toHaveBeenCalledWith(f.rawStream);
    expect(f.destination.channelCount).toBe(1);
    expect(f.destination.channelCountMode).toBe('explicit');
    expect(f.source.connect).toHaveBeenCalledExactlyOnceWith(f.destination);
    expect(input.track).toBe(f.branch);
    input.stopInput(); input.stopInput();
    expect(f.branchStop).toHaveBeenCalledTimes(1);
    expect(f.rawStop).not.toHaveBeenCalled();
    await input.dispose(); await input.dispose();
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.source.disconnect).toHaveBeenCalledTimes(1);
    expect(f.rawStop).not.toHaveBeenCalled();
  });

  it('releases a failed conversion without stopping the original recording stream', async () => {
    const f = fixture(true);
    await expect(createSharedRecognitionInput(f.rawStream, f.MockContext)).rejects.toThrow('MOCK_RESUME_FAILURE');
    expect(f.branchStop).toHaveBeenCalledTimes(1);
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.rawStop).not.toHaveBeenCalled();
  });
});

describe('G0 replay boundaries', () => {
  it('covers the reported 578.88 second recording once without gaps or overlaps', () => {
    const windows = replayWindows(578.88, 20);
    expect(windows).toHaveLength(29);
    expect(windows[0].offset).toBe(0);
    windows.slice(1).forEach((window, index) => {
      expect(window.offset).toBeCloseTo(windows[index].offset + windows[index].duration);
    });
    expect(windows.reduce((sum, window) => sum + window.duration, 0)).toBeCloseTo(578.88);
    expect(windows.at(-1)?.duration).toBeCloseTo(18.88);
  });
  it('does not create empty windows at exact boundaries and keeps whole-segment control', () => {
    expect(replayWindows(40, 20)).toHaveLength(2);
    expect(replayWindows(20.28, 600)).toEqual([{ offset: 0, duration: 20.28 }]);
    expect(() => replayWindows(Infinity, 20)).toThrow();
    expect(() => replayWindows(20, 0)).toThrow();
  });
});

describe('G0 bounded recognition recovery', () => {
  it('stops after three restarts without progress and only resets on confirmed progress', () => {
    const budget = restartBudget();
    expect([budget.next(false), budget.next(false), budget.next(false), budget.next(false)]).toEqual([500, 1500, 3000, null]);
    expect(budget.next(true)).toBe(500);
    expect(budget.next(false)).toBe(1500);
  });
});

describe('G0 recognition snapshots', () => {
  it('keeps final text while replacing interim text and removing withdrawn interim slots', () => {
    const run = resultAccumulator();
    expect(run.update([result('我真的真的想做', true), result('暂时', false)], false).text).toBe('我真的真的想做暂时');
    expect(run.update([result('我真的真的想做', true), result('临时更新', false)], false).text).toBe('我真的真的想做临时更新');
    expect(run.update([result('我真的真的想做', true)], false).text).toBe('我真的真的想做');
  });
  it('does not promote a replaced Chrome interim sentence into final text', () => {
    const run = resultAccumulator();
    expect(run.update([result('第一句尚未确认', false)], true).text).toBe('');
    expect(run.update([result('第二句', false)], true).text).toBe('');
    expect(run.update([result('第二句', true)], true)).toEqual({ text: '第二句', finalText: '第二句', finalCount: 1 });
  });
  it('keeps result index zero isolated between recognition instances', () => {
    const first = resultAccumulator(), second = resultAccumulator();
    expect(first.update([result('前一轮', true)], true).text).toBe('前一轮');
    expect(second.update([result('后一轮', true)], true).text).toBe('后一轮');
  });
});
