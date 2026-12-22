import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCanvasGuidance, type GuidanceStep } from '@/lib/canvasGuidance';
import type { CanvasViewport } from '@/lib/canvasMath';

function connectedGuidance(pan: (viewport: CanvasViewport) => void, freeze: () => void) {
  const guidance = createCanvasGuidance();
  guidance.connect({ pan, freeze });
  return guidance;
}

const step = (id: string, overrides: Partial<GuidanceStep> = {}): GuidanceStep => ({
  kind: 'node', id, pulse: true, animate: true, viewport: { scale: 1, panX: 10, panY: 20 }, ...overrides,
});
const one = (value: GuidanceStep) => (index: number) => index === 0 ? value : undefined;

describe('canvas guidance lifecycle', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('publishes only meaningful snapshots, then finishes without leaving timers', () => {
    const pan = vi.fn(), changed = vi.fn();
    const guidance = connectedGuidance(pan, vi.fn());
    guidance.subscribe(changed);
    guidance.start(() => undefined);
    guidance.stop();
    expect(changed).not.toHaveBeenCalled();
    guidance.start(one(step('a')));
    expect(changed).toHaveBeenCalledTimes(1);
    expect(pan).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(239);
    expect(guidance.getSnapshot().pulseNodeId).toBeNull();
    vi.advanceTimersByTime(1);
    expect(guidance.getSnapshot().pulseNodeId).toBe('a');
    vi.advanceTimersByTime(1200);
    expect(guidance.getSnapshot()).toEqual(guidance.getServerSnapshot());
    expect(changed).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels a moving session once and prevents its delayed cue from replacing the next session', () => {
    const freeze = vi.fn(), changed = vi.fn();
    const guidance = connectedGuidance(vi.fn(), freeze);
    guidance.subscribe(changed);
    guidance.start(one(step('old')));
    vi.advanceTimersByTime(80);
    guidance.cancel();
    guidance.cancel();
    expect(freeze).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledTimes(1); // Resource cleanup publishes no reset.
    guidance.start(one(step('new', { viewport: null })));
    vi.advanceTimersByTime(240);
    expect(guidance.getSnapshot().pulseNodeId).toBe('new');
    expect(vi.getTimerCount()).toBe(1);
    vi.runAllTimers();
    expect(guidance.getSnapshot().pulseNodeId).toBeNull();
  });

  it('stops safely during pan or cue display, and publishes idle only once', () => {
    const freeze = vi.fn(), changed = vi.fn();
    const guidance = connectedGuidance(vi.fn(), freeze);
    guidance.subscribe(changed);
    guidance.start(one(step('a')));
    guidance.stop(); guidance.stop();
    expect(freeze).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledTimes(2);
    vi.runAllTimers();
    expect(changed).toHaveBeenCalledTimes(2);
    guidance.start(one(step('b')));
    vi.advanceTimersByTime(240);
    guidance.stop();
    expect(freeze).toHaveBeenCalledTimes(1); // Completed pans require no style read.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('supports reduced motion and already-visible nodes without animated waiting', () => {
    const pan = vi.fn();
    const guidance = connectedGuidance(pan, vi.fn());
    guidance.start(one(step('reduced', { animate: false })));
    vi.advanceTimersByTime(0);
    expect(guidance.getSnapshot()).toMatchObject({ guidedPan: false, pulseNodeId: 'reduced' });
    guidance.start(one(step('visible', { viewport: null })));
    vi.advanceTimersByTime(0);
    expect(guidance.getSnapshot()).toMatchObject({ guidedPan: false, pulseNodeId: 'visible' });
    expect(pan).toHaveBeenCalledTimes(1);
    guidance.stop();
  });

  it('skips missing targets and resolves later stations against current data', () => {
    let next = 'before';
    const guidance = connectedGuidance(vi.fn(), vi.fn());
    guidance.start(index => index === 0 ? null : index === 1 ? step('theme', { kind: 'theme', pulse: false })
      : index === 2 ? step(next, { viewport: null }) : undefined);
    vi.advanceTimersByTime(240);
    expect(guidance.getSnapshot().themeId).toBe('theme');
    next = 'after';
    vi.advanceTimersByTime(3000);
    vi.advanceTimersByTime(0);
    expect(guidance.getSnapshot().themeId).toBeNull();
    // The zero-delay cue is pending at the station boundary.
    vi.advanceTimersByTime(1);
    expect(guidance.getSnapshot().pulseNodeId).toBe('after');
    guidance.stop();
  });

  it('unsubscribes listeners and tolerates setup/cleanup/setup without stale work', () => {
    const changed = vi.fn(), freeze = vi.fn();
    const guidance = connectedGuidance(vi.fn(), freeze);
    const unsubscribe = guidance.subscribe(changed);
    guidance.start(one(step('a')));
    guidance.cancel();
    guidance.start(one(step('b')));
    expect(vi.getTimerCount()).toBe(1);
    unsubscribe();
    const calls = changed.mock.calls.length;
    vi.runAllTimers();
    expect(changed).toHaveBeenCalledTimes(calls);
    expect(guidance.getSnapshot()).toEqual(guidance.getServerSnapshot());
    expect(freeze).toHaveBeenCalledTimes(1);
  });

  it('has no browser effects before connection and cancels work on disconnection', () => {
    const guidance = createCanvasGuidance();
    guidance.start(one(step('unconnected')));
    expect(guidance.getSnapshot()).toEqual(guidance.getServerSnapshot());
    expect(vi.getTimerCount()).toBe(0);
    const pan = vi.fn(), freeze = vi.fn();
    const disconnect = guidance.connect({ pan, freeze });
    guidance.start(one(step('connected')));
    expect(pan).toHaveBeenCalledTimes(1);
    disconnect(); disconnect();
    expect(freeze).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    guidance.start(one(step('disconnected')));
    expect(guidance.getSnapshot()).toEqual(guidance.getServerSnapshot());
    expect(pan).toHaveBeenCalledTimes(1);
  });

  it('reconnects after cleanup and ignores stale disconnect callbacks', () => {
    const guidance = createCanvasGuidance();
    const oldPan = vi.fn(), oldFreeze = vi.fn(), nextPan = vi.fn();
    const oldDisconnect = guidance.connect({ pan: oldPan, freeze: oldFreeze });
    guidance.start(one(step('old')));
    oldDisconnect();
    const disconnect = guidance.connect({ pan: nextPan, freeze: vi.fn() });
    guidance.start(one(step('new')));
    oldDisconnect();
    vi.advanceTimersByTime(240);
    expect(guidance.getSnapshot().pulseNodeId).toBe('new');
    expect(oldFreeze).toHaveBeenCalledTimes(1);
    expect(nextPan).toHaveBeenCalledTimes(1);
    disconnect();
    expect(vi.getTimerCount()).toBe(0);
  });
});
