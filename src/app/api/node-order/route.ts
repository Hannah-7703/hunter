import { validateSession } from '@/lib/auth';
import { CanvasMutationError, reorderNodes } from '@/lib/canvasMutations';

export async function PATCH(request: Request) {
  try {
    const session = await validateSession(request);
    if (!session || request.headers.get('X-Workspace-User') !== session.userId) return Response.json({ code: 'SESSION_INVALID' }, { status: 401 });
    const raw = await request.json().catch(() => null);
    const ids = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 5000
      && value.every(id => typeof id === 'string' && id.length > 0 && id.length <= 200);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)
      || Object.keys(raw).length !== 3 || !Object.keys(raw).every(key => ['themeId', 'expectedIds', 'orderedIds'].includes(key))
      || !(raw.themeId === null || typeof raw.themeId === 'string' && raw.themeId.length > 0 && raw.themeId.length <= 200)
      || !ids(raw.expectedIds) || !ids(raw.orderedIds)) return Response.json({ code: 'INVALID_NODE_ORDER' }, { status: 400 });
    const result = await reorderNodes(session.userId, raw.themeId, raw.expectedIds, raw.orderedIds);
    return Response.json(result);
  } catch (error) {
    return Response.json({ code: error instanceof CanvasMutationError ? error.code : 'CANVAS_UNAVAILABLE' }, { status: error instanceof CanvasMutationError ? error.status : 503 });
  }
}
