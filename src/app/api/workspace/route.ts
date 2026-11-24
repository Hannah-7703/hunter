import { validateSession } from '@/lib/auth';
import { readWorkspacePage } from '@/lib/readWorkspace';
import type { WorkspaceCollection } from '@/shared/workspace';

export const dynamic = 'force-dynamic';
export async function GET(request: Request): Promise<Response> {
  try {
    const context = await validateSession(request);
    if (!context) return Response.json({ code: 'SESSION_INVALID' }, { status: 401 });
    // This header is only an account-switch fence; identity still comes from the session.
    if (request.headers.has('X-Workspace-User') && request.headers.get('X-Workspace-User') !== context.userId) return Response.json({ code: 'SESSION_CHANGED' }, { status: 401 });
    const params = new URL(request.url).searchParams;
    const collection = params.get('collection') ?? 'notes';
    const offsetText = params.get('offset') ?? '0';
    const limitText = params.get('limit') ?? '100';
    const offset = Number(offsetText), limit = Number(limitText);
    if (![...params.keys()].every(k => ['collection', 'offset', 'limit'].includes(k)) ||
      !['notes', 'themes', 'nodes', 'operations'].includes(collection) ||
      !/^\d+$/.test(offsetText) || !/^\d+$/.test(limitText) || !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100) return Response.json({ code: 'INVALID_INPUT' }, { status: 400 });
    return Response.json(await readWorkspacePage(context.userId, collection as WorkspaceCollection, offset, limit),
      { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ code: 'WORKSPACE_UNAVAILABLE' }, { status: 503 });
  }
}
