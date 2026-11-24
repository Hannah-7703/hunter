import { validateSession } from '@/lib/auth';
import { readNoteOperation } from '@/lib/noteOperations';

export const dynamic = 'force-dynamic';
export async function GET(request: Request, { params }: { params: Promise<{ operationId: string }> }): Promise<Response> {
  try {
    const context = await validateSession(request);
    if (!context) return Response.json({ code: 'SESSION_INVALID' }, { status: 401 });
    const { operationId } = await params;
    const operation = await readNoteOperation(context.userId, operationId);
    return operation ? Response.json(operation, { headers: { 'Cache-Control': 'no-store' } })
      : Response.json({ code: 'OPERATION_NOT_FOUND' }, { status: 404 });
  } catch {
    return Response.json({ code: 'OPERATION_UNAVAILABLE' }, { status: 503 });
  }
}
