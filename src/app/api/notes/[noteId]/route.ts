import { validateSession } from '@/lib/auth';
import { editNote, NoteMutationError } from '@/lib/noteMutations';
import { readWorkspaceNote } from '@/lib/readWorkspace';
import { NoteEditInputError, parseNoteEdit } from '@/shared/noteEditing';
import { operationDatabaseForUser } from '@/lib/noteOperations';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ noteId: string }> };
async function handle(request: Request, { params }: Context, editing: boolean) {
  try {
    const session = await validateSession(request);
    if (!session) return Response.json({ code: 'SESSION_INVALID' }, { status: 401 });
    if (request.headers.has('X-Workspace-User') && request.headers.get('X-Workspace-User') !== session.userId) return Response.json({ code: 'SESSION_CHANGED' }, { status: 401 });
    const { noteId } = await params;
    if (!noteId || noteId.length > 200) return Response.json({ code: 'INVALID_EDIT_INPUT' }, { status: 400 });
    let result;
    if (editing) {
      let body: unknown; try { body = await request.json(); } catch { return Response.json({ code: 'INVALID_EDIT_INPUT' }, { status: 400 }); }
      result = await editNote(session.userId, noteId, parseNoteEdit(body));
    } else result = await readWorkspaceNote(session.userId, noteId);
    return result ? Response.json(result, { headers: { 'Cache-Control': 'no-store' } }) : Response.json({ code: 'NOTE_NOT_FOUND' }, { status: 404 });
  } catch (error) {
    if (error instanceof NoteEditInputError) return Response.json({ code: 'INVALID_EDIT_INPUT' }, { status: 400 });
    if (error instanceof NoteMutationError) return Response.json({ code: error.code }, { status: error.status });
    return Response.json({ code: 'NOTE_UNAVAILABLE' }, { status: 503 });
  }
}
export function GET(request: Request, context: Context) { return handle(request, context, false); }
export function PATCH(request: Request, context: Context) { return handle(request, context, true); }

export async function DELETE(request: Request, { params }: Context) {
  try {
    const session = await validateSession(request);
    if (!session) return Response.json({ code: 'SESSION_INVALID' }, { status: 401 });
    if (request.headers.get('X-Workspace-User') !== session.userId) return Response.json({ code: 'SESSION_CHANGED' }, { status: 401 });
    const { noteId } = await params;
    const body = await request.json().catch(() => null) as { expectedNodes?: number } | null;
    if (!noteId || noteId.length > 200 || !Number.isSafeInteger(body?.expectedNodes) || Number(body?.expectedNodes) < 0) {
      return Response.json({ code: 'INVALID_DELETE_INPUT' }, { status: 400 });
    }
    const { data, error } = await operationDatabaseForUser(session.userId).rpc('phase_3_delete_note', {
      p_user_id: session.userId, p_note_id: noteId, p_expected_nodes: body?.expectedNodes,
    });
    if (error) return Response.json({ code: 'NOTE_UNAVAILABLE' }, { status: 503 });
    if (!data) return Response.json({ code: 'NOTE_NOT_FOUND' }, { status: 404 });
    if (data.status === 'count_changed') return Response.json({ code: 'DELETE_COUNT_CHANGED' }, { status: 409 });
    return Response.json(data, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return Response.json({ code: 'NOTE_UNAVAILABLE' }, { status: 503 }); }
}
