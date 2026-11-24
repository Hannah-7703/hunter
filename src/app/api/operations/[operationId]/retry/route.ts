import { validateSession } from '@/lib/auth';
import { NoteMutationError, retryOperation } from '@/lib/noteMutations';
import { isOperationId } from '@/shared/noteOperation';
import { NoteEditInputError, parseRetryVersion } from '@/shared/noteEditing';
export async function POST(request: Request, { params }: { params: Promise<{ operationId: string }> }) {
  try {
    const session = await validateSession(request);
    if (!session) return Response.json({ code: 'SESSION_INVALID' }, { status: 401 });
    if (request.headers.has('X-Workspace-User') && request.headers.get('X-Workspace-User') !== session.userId) return Response.json({ code: 'SESSION_CHANGED' }, { status: 401 });
    const { operationId } = await params;
    if (!isOperationId(operationId)) return Response.json({ code: 'INVALID_EDIT_INPUT' }, { status: 400 });
    let body: unknown; try { body = await request.json(); } catch { return Response.json({ code: 'INVALID_EDIT_INPUT' }, { status: 400 }); }
    const operation = await retryOperation(session.userId, operationId, parseRetryVersion(body));
    return operation ? Response.json(operation, { headers: { 'Cache-Control': 'no-store' } }) : Response.json({ code: 'OPERATION_NOT_FOUND' }, { status: 404 });
  } catch (error) {
    if (error instanceof NoteEditInputError) return Response.json({ code: 'INVALID_EDIT_INPUT' }, { status: 400 });
    if (error instanceof NoteMutationError) return Response.json({ code: error.code }, { status: error.status });
    return Response.json({ code: 'OPERATION_UNAVAILABLE' }, { status: 503 });
  }
}
