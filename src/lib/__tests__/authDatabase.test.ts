import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => storage }));
import { dbVerifyInviteCode, dbValidateSession, dbCreateSession, dbRevokeSession, DatabaseOperationError } from '@/lib/db';

function query(data: unknown = null, error: { code: string } | null = null) {
  const result = { data, error };
  const builder = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(), insert: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue(result),
    then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
  };
  storage.from.mockReturnValueOnce(builder);
  return builder;
}

describe('extracted invite and session database contract', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_KEY', 'test-key');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('looks up hashed invites and marks first use only when unset', async () => {
    const lookup = query({ user_uuid: 'user-a', status: 'active' });
    const mark = query();
    expect(await dbVerifyInviteCode('A0B1')).toBe('user-a');
    expect(lookup.eq).toHaveBeenCalledWith('code_hash', createHash('sha256').update('A0B1').digest('hex'));
    expect(mark.is).toHaveBeenCalledWith('used_at', null);
    expect(storage.from).toHaveBeenNthCalledWith(1, 'invite_codes');
  });

  it('rejects inactive invites without modifying them', async () => {
    query({ user_uuid: 'user-a', status: 'revoked' });
    expect(await dbVerifyInviteCode('TEST')).toBeNull();
    expect(storage.from).toHaveBeenCalledTimes(1);
  });

  it('retains plaintext invite compatibility and hash backfill', async () => {
    query();
    const legacy = query({ user_uuid: 'user-a', status: 'active', code_hash: null });
    const backfill = query();
    expect(await dbVerifyInviteCode('TEST')).toBe('user-a');
    expect(legacy.eq).toHaveBeenCalledWith('code', 'TEST');
    expect(backfill.update).toHaveBeenCalledWith({ code_hash: createHash('sha256').update('TEST').digest('hex') });
    expect(backfill.eq).toHaveBeenCalledWith('code', 'TEST');
  });

  it('does not accept a plaintext fallback with an existing hash', async () => {
    query(); query({ user_uuid: 'user-a', status: 'active', code_hash: 'other-hash' });
    expect(await dbVerifyInviteCode('TEST')).toBeNull();
    expect(storage.from).toHaveBeenCalledTimes(2);
  });

  it('propagates database codes instead of accepting an unavailable invite', async () => {
    query(null, { code: '42501' });
    await expect(dbVerifyInviteCode('TEST')).rejects.toMatchObject({ databaseCode: '42501' });
    query({ user_uuid: 'user-a', status: 'active' }); query(null, { code: '42501' });
    await expect(dbVerifyInviteCode('TEST')).rejects.toBeInstanceOf(DatabaseOperationError);
  });

  it.each([
    { revoked: true, expires_at: '2999-01-01T00:00:00Z' },
    { revoked: false, expires_at: '2000-01-01T00:00:00Z' },
  ])('rejects revoked or expired sessions: %j', async row => {
    query({ user_uuid: 'user-a', ...row });
    expect(await dbValidateSession('hash')).toBeNull();
  });

  it('returns only the user identity for an active session', async () => {
    const lookup = query({ user_uuid: 'user-a', revoked: false, expires_at: '2999-01-01T00:00:00Z' });
    expect(await dbValidateSession('hash')).toBe('user-a');
    expect(lookup.eq).toHaveBeenCalledWith('token_hash', 'hash');
  });

  it('keeps session creation and revocation scoped to the existing storage protocol', async () => {
    const create = query();
    await dbCreateSession('user-a', 'hash', '2999-01-01T00:00:00Z');
    expect(create.insert).toHaveBeenCalledWith({ user_uuid: 'user-a', token_hash: 'hash', expires_at: '2999-01-01T00:00:00Z' });
    const revoke = query();
    await dbRevokeSession('hash');
    expect(revoke.update).toHaveBeenCalledWith({ revoked: true });
    expect(revoke.eq).toHaveBeenCalledWith('token_hash', 'hash');
  });
});
