import { validateSession } from '@/lib/auth';
import { CanvasMutationError, moveNode, removeNode } from '@/lib/canvasMutations';
import { parseNodeExpectation, parseNodeMove } from '@/shared/nodeEditing';

async function mutation(request: Request, params: Promise<{ nodeId: string }>, deleting: boolean) {
  try {
    const session = await validateSession(request);
    if (!session || request.headers.get('X-Workspace-User') !== session.userId) return Response.json({ code: 'SESSION_INVALID' }, { status: 401 });
    const { nodeId } = await params;
    if (!nodeId || nodeId.length > 200) return Response.json({ code: 'INVALID_NODE_INPUT' }, { status: 400 });
    const raw = await request.json().catch(() => null);
    let input;
    try {
      if (deleting) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== 2 || !Object.keys(raw).every(key => ['expected', 'requestId'].includes(key))
          || typeof raw.requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw.requestId)) throw new Error();
        input = { expected: parseNodeExpectation(raw.expected), requestId: raw.requestId as string };
      } else input = parseNodeMove(raw);
    } catch { return Response.json({ code: 'INVALID_NODE_INPUT' }, { status: 400 }); }
    const result = 'requestId' in input ? await removeNode(session.userId, nodeId, input.expected, input.requestId) : await moveNode(session.userId, nodeId, input);
    return result ? Response.json(result) : Response.json({ code: 'NODE_NOT_FOUND' }, { status: 404 });
  } catch (error) {
    return Response.json({ code: error instanceof CanvasMutationError ? error.code : 'CANVAS_UNAVAILABLE' }, { status: error instanceof CanvasMutationError ? error.status : 503 });
  }
}
export function PATCH(request: Request, { params }: { params: Promise<{ nodeId: string }> }) { return mutation(request, params, false); }
export function DELETE(request: Request, { params }: { params: Promise<{ nodeId: string }> }) { return mutation(request, params, true); }
