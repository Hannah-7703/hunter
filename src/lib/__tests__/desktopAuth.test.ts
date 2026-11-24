import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  dbValidateSession: vi.fn(), dbCreateSession: vi.fn(), dbVerifyInviteCode: vi.fn(), dbRevokeSession: vi.fn(),
  DatabaseOperationError: class extends Error { databaseCode = '42501'; },
}));
vi.mock('@/lib/db', () => db);
vi.mock('@/lib/logger', () => ({ logError: vi.fn() }));
import { validateSession } from '@/lib/auth';
import { GET as me } from '@/app/api/auth/me/route';
import { POST as login } from '@/app/api/invite/verify/route';
import { POST as logout } from '@/app/api/auth/logout/route';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const request = (code: unknown) => new Request('http://localhost/api/invite/verify', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
});

describe('desktop authentication after consolidation', () => {
  beforeEach(() => vi.resetAllMocks());

  it('does not query storage when there is no session cookie', async () => {
    expect(await validateSession(new Request('http://localhost'))).toBeNull();
    expect(db.dbValidateSession).not.toHaveBeenCalled();
  });

  it('uses the hashed cookie and server identity rather than a supplied identity', async () => {
    db.dbValidateSession.mockResolvedValue('actual-user');
    const response = await me(new Request('http://localhost/api/auth/me?userId=forged', {
      headers: { Cookie: 'other=value; hunter_session=secret', 'X-Workspace-User': 'forged' },
    }));
    expect(db.dbValidateSession).toHaveBeenCalledWith(hash('secret'));
    expect(await response.json()).toEqual({ authenticated: true, userId: 'actual-user' });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('returns an unauthenticated result for a rejected session', async () => {
    db.dbValidateSession.mockResolvedValue(null);
    const response = await me(new Request('http://localhost', { headers: { Cookie: 'hunter_session=expired' } }));
    expect(await response.json()).toEqual({ authenticated: false, userId: null });
  });

  it('reports unavailable authentication without exposing storage errors', async () => {
    db.dbValidateSession.mockRejectedValue(new Error('private-storage-error'));
    const response = await me(new Request('http://localhost', { headers: { Cookie: 'hunter_session=secret' } }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: 'AUTH_UNAVAILABLE' });
  });

  it.each([null, '', '!@#', 123])('rejects an invalid invite %s without creating a session', async code => {
    expect((await login(request(code))).status).toBe(400);
    expect(db.dbCreateSession).not.toHaveBeenCalled();
  });

  it('normalizes the invite, preserves 0/1, stores only the hash and issues the existing cookie', async () => {
    db.dbVerifyInviteCode.mockResolvedValue('actual-user');
    const response = await login(request(' a0-b1 '));
    expect(response.status).toBe(200);
    expect(db.dbVerifyInviteCode).toHaveBeenCalledWith('A0B1');
    const cookie = response.headers.get('Set-Cookie')!;
    const token = cookie.match(/^hunter_session=([a-f0-9]{64});/)?.[1];
    expect(token).toBeTruthy();
    expect(db.dbCreateSession).toHaveBeenCalledWith('actual-user', hash(token!), expect.any(String));
    const expiresAt = Date.parse(db.dbCreateSession.mock.calls[0][2]);
    expect(expiresAt - Date.now()).toBeGreaterThan(6 * 24 * 60 * 60 * 1000);
    expect(cookie).toContain('HttpOnly; Path=/; Max-Age=604800; SameSite=Lax');
    expect(await response.json()).toEqual({ success: true });
  });

  it('does not create a session for an inactive or unknown invite', async () => {
    db.dbVerifyInviteCode.mockResolvedValue(null);
    expect((await login(request('TEST'))).status).toBe(401);
    expect(db.dbCreateSession).not.toHaveBeenCalled();
  });

  it('does not issue a cookie when session creation fails', async () => {
    db.dbVerifyInviteCode.mockResolvedValue('actual-user');
    db.dbCreateSession.mockRejectedValue(new Error('private-storage-error'));
    const response = await login(request('TEST'));
    expect(response.status).toBe(503);
    expect(response.headers.get('Set-Cookie')).toBeNull();
  });

  it('revokes the hashed session and expires the cookie on logout', async () => {
    const response = await logout(new Request('http://localhost', { method: 'POST', headers: { Cookie: 'hunter_session=secret' } }));
    expect(db.dbRevokeSession).toHaveBeenCalledWith(hash('secret'));
    expect(response.headers.get('Set-Cookie')).toContain('Max-Age=0');
    expect(response.status).toBe(200);
  });

  it('supports logout without a session', async () => {
    const response = await logout(new Request('http://localhost', { method: 'POST' }));
    expect(response.status).toBe(200);
    expect(db.dbRevokeSession).not.toHaveBeenCalled();
  });
});
