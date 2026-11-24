import { validateSession } from '@/lib/auth';
import { acceptNote, NoteOperationError } from '@/lib/noteOperations';
import { OperationInputError, parseSubmitNote } from '@/shared/noteOperation';

export async function POST(request: Request): Promise<Response> {
  try {
    const context = await validateSession(request);
    if (!context) return Response.json({ code: 'SESSION_INVALID' }, { status: 401 });
    if (request.headers.has('X-Workspace-User') && request.headers.get('X-Workspace-User') !== context.userId) return Response.json({ code: 'SESSION_CHANGED' }, { status: 401 });
    let body: unknown;
    try { body = await request.json(); }
    catch { return Response.json({ code: 'INVALID_INPUT' }, { status: 400 }); }
    const input = parseSubmitNote(body);
    return Response.json(await acceptNote(context.userId, input), { status: 202 });
  } catch (error) {
    if (error instanceof OperationInputError) return Response.json({ code: error.code }, { status: 400 });
    if (error instanceof NoteOperationError && error.code === 'OPERATION_CONFLICT') return Response.json({ code: error.code }, { status: 409 });
    if (error instanceof NoteOperationError && error.code === 'OPERATION_DELETED') return Response.json({ code: error.code }, { status: 410 });
    return Response.json({ code: 'OPERATION_UNAVAILABLE' }, { status: 503 });
  }
}
