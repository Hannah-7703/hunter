import { validateSession } from '@/lib/auth';
import { advanceOrganization } from '@/lib/advanceOrganization';
import { isOperationId } from '@/shared/noteOperation';

export const maxDuration = 60;
export async function POST(request: Request, { params }: { params: Promise<{ operationId: string }> }): Promise<Response> {
  try {
    const context = await validateSession(request);
    if (!context) return Response.json({ code: 'SESSION_INVALID' }, { status: 401 });
    if (request.headers.has('X-Workspace-User') && request.headers.get('X-Workspace-User') !== context.userId) return Response.json({ code: 'SESSION_CHANGED' }, { status: 401 });
    const { operationId } = await params;
    if (!isOperationId(operationId)) return Response.json({ code: 'INVALID_INPUT' }, { status: 400 });
    const operation = await advanceOrganization(context.userId, operationId);
    return operation ? Response.json(operation, { headers: { 'Cache-Control': 'no-store' } })
      : Response.json({ code: 'OPERATION_NOT_FOUND' }, { status: 404 });
  } catch {
    return Response.json({ code: 'OPERATION_UNAVAILABLE' }, { status: 503 });
  }
}
