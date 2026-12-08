import { describe, expect, it } from 'vitest';
import { createRecordingSession, ownsRecording, touchRecording, RECORDING_TTL_MS } from '@/shared/recording';

describe('recording lifecycle boundaries', () => {
  it('never extends expiry on reads and refuses revival at the exact expiry boundary', () => {
    const session = createRecordingSession('a', 'recording', 'operation', 100);
    expect(session.expiresAt).toBe(100 + RECORDING_TTL_MS);
    expect(touchRecording(session, 200).expiresAt).toBe(200 + RECORDING_TTL_MS);
    expect(session.lastUserActivityAt).toBe(100);
    expect(() => touchRecording(session, session.expiresAt)).toThrow('EXPIRED');
  });
  it('rejects stale, foreign account and foreign session writers', () => {
    const lease = { userId: 'a', recordingId: 'r', ownerToken: 'first', expiresAt: 100 };
    expect(ownsRecording(lease, 'a', 'r', 'first', 99)).toBe(true);
    expect(ownsRecording(lease, 'a', 'r', 'first', 100)).toBe(false);
    expect(ownsRecording(lease, 'b', 'r', 'first', 99)).toBe(false);
    expect(ownsRecording(lease, 'a', 'other', 'first', 99)).toBe(false);
    expect(ownsRecording(lease, 'a', 'r', 'second', 99)).toBe(false);
  });
});
