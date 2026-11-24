import { validateSession } from '@/lib/auth';
import { renameTheme } from '@/lib/themeMutations';
import { normalizeThemeTitle } from '@/shared/themeTitle';

export async function PATCH(request: Request, { params }: { params: Promise<{ themeId: string }> }) {
  try {
    const session = await validateSession(request);
    if (!session) return Response.json({ code: 'SESSION_INVALID' }, { status: 401 });
    if (request.headers.get('X-Workspace-User') !== session.userId) return Response.json({ code: 'SESSION_CHANGED' }, { status: 401 });

    const { themeId } = await params;
    const body = await request.json().catch(() => null);
    const title = typeof body?.title === 'string' ? normalizeThemeTitle(body.title) : null;
    if (!themeId || themeId.length > 200 || !title || typeof body?.expectedTitle !== 'string' || body.expectedTitle.length > 2000
      || !Object.keys(body).every(key => key === 'title' || key === 'expectedTitle')) {
      return Response.json({ code: 'INVALID_THEME_TITLE' }, { status: 400 });
    }

    const saved = await renameTheme(session.userId, themeId, title, body.expectedTitle);
    if (saved === 'conflict') return Response.json({ code: 'THEME_TITLE_CHANGED' }, { status: 409 });
    if (!saved) return Response.json({ code: 'THEME_NOT_FOUND' }, { status: 404 });
    return Response.json(saved);
  } catch {
    return Response.json({ code: 'THEME_UNAVAILABLE' }, { status: 503 });
  }
}
