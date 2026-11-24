import { validateSession } from '@/lib/auth';
export const dynamic = 'force-dynamic';
export async function GET(request: Request): Promise<Response> {
  try {
    const context = await validateSession(request);
    return Response.json({ authenticated: Boolean(context), userId: context?.userId ?? null },
      { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ code: 'AUTH_UNAVAILABLE' }, { status: 503 });
  }
}
