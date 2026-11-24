'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { workspaceRequest } from '@/lib/workspaceClient';

export function DesktopAuth({ children }: { children: (userId: string) => ReactNode }) {
  const [identity, setIdentity] = useState<{ authenticated: boolean; userId: string | null } | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    workspaceRequest<{ authenticated: boolean; userId: string | null }>('/api/auth/me')
      .then(value => { if (active) setIdentity(value); })
      .catch(() => { if (active) setError('暂时无法确认登录状态，请重试'); });
    return () => { active = false; };
  }, [revision]);
  useEffect(() => {
    const reset = () => { setIdentity(null); setError(''); setRevision(value => value + 1); };
    window.addEventListener('aha-session-invalid', reset);
    return () => window.removeEventListener('aha-session-invalid', reset);
  }, []);
  if (identity?.authenticated && identity.userId) return children(identity.userId);
  if (!identity && !error) return <main className="desktop-workspace"><div className="glass-status-pill" role="status">正在确认登录状态…</div></main>;
  return <main className="desktop-workspace"><section className="workspace-status auth-panel" aria-label="登录">
    <h1>Aha Hunter</h1>
    {!identity ? <><p>{error || '正在确认登录状态…'}</p>{error && <button className="organize" onClick={() => { setError(''); setRevision(value => value + 1); }}>重试</button>}</> :
      <form onSubmit={async event => {
        event.preventDefault(); if (busy || !code.trim()) return;
        setBusy(true); setError('');
        try {
          await workspaceRequest('/api/invite/verify', { method: 'POST', body: JSON.stringify({ code: code.trim() }) });
          setCode(''); setIdentity(null); setRevision(value => value + 1);
        } catch { setError('认证失败，请检查邀请码或稍后重试'); }
        finally { setBusy(false); }
      }}><label htmlFor="invite-code">输入邀请码进入工作台</label><input id="invite-code" value={code} onChange={event => setCode(event.target.value)} autoComplete="off" required disabled={busy} />
        <button className="organize" type="submit" disabled={busy || !code.trim()}>{busy ? '正在认证…' : '进入工作台'}</button></form>}
    {identity && error && <p role="alert">{error}</p>}
  </section></main>;
}
