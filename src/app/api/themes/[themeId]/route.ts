import { validateSession } from '@/lib/auth';
import { CanvasMutationError, editTheme } from '@/lib/canvasMutations';
import { parseThemeEdit } from '@/shared/themeEditing';

export async function PATCH(request: Request, { params }: { params: Promise<{ themeId: string }> }) {
  try {
    const session = await validateSession(request);
    if (!session) return Response.json({ code: 'SESSION_INVALID' }, { status: 401 });
    if (request.headers.get('X-Workspace-User') !== session.userId) return Response.json({ code: 'SESSION_CHANGED' }, { status: 401 });

    const { themeId } = await params;
    const body = await request.json().catch(() => null);
    let edit;
    try { edit = parseThemeEdit(body); } catch {
      return Response.json({ code: 'INVALID_THEME_TITLE' }, { status: 400 });
    }
    if (!themeId || themeId.length > 200) return Response.json({ code: 'INVALID_THEME_TITLE' }, { status: 400 });
    const saved = await editTheme(session.userId, themeId, edit);
    if (!saved) return Response.json({ code: 'THEME_NOT_FOUND' }, { status: 404 });
    return Response.json(saved);
  } catch (error) {
    if (error instanceof CanvasMutationError) return Response.json({ code: error.code }, { status: error.status });
    return Response.json({ code: 'THEME_UNAVAILABLE' }, { status: 503 });
  }
}
