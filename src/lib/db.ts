import { createHash } from 'crypto';
import { createClient } from '@supabase/supabase-js';

// Carries only a database-generated code so route logs remain content-free.
export class DatabaseOperationError extends Error {
  readonly databaseCode: string | null;

  constructor(operation: string, databaseCode: string | null) {
    super(operation);
    this.name = 'DatabaseOperationError';
    this.databaseCode = databaseCode;
  }
}

function createSupabaseClient() {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_KEY;

  if (!supabaseUrl || !supabaseServiceKey) {
    throw new Error('缺少 SUPABASE_URL 或 SUPABASE_SERVICE_KEY 环境变量');
  }

  return createClient(supabaseUrl, supabaseServiceKey);
}

let supabaseClient: ReturnType<typeof createSupabaseClient> | undefined;

function getSupabaseClient(): ReturnType<typeof createSupabaseClient> {
  if (!supabaseClient) {
    supabaseClient = createSupabaseClient();
  }

  return supabaseClient;
}

function hashCode(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

export async function dbVerifyInviteCode(code: string): Promise<string | null> {
  const codeHash = hashCode(code);

  // 先按 hash 查
  const { data: byHash, error: byHashError } = await getSupabaseClient()
    .from('invite_codes')
    .select('user_uuid, status')
    .eq('code_hash', codeHash)
    .maybeSingle();

  if (byHashError) {
    throw new DatabaseOperationError('INVITE_LOOKUP_BY_HASH_FAILED', byHashError.code ?? null);
  }

  if (byHash) {
    if ((byHash as Record<string, unknown>).status !== 'active') return null;
    const uuid = (byHash as Record<string, unknown>).user_uuid as string;
    // 首次使用时标记 used_at
    const { error: markUsedError } = await getSupabaseClient()
      .from('invite_codes')
      .update({ used_at: new Date().toISOString() })
      .eq('code_hash', codeHash)
      .is('used_at', null);
    if (markUsedError) {
      throw new DatabaseOperationError('INVITE_MARK_USED_FAILED', markUsedError.code ?? null);
    }
    return uuid;
  }

  // 向后兼容：未迁移的旧数据（code_hash 为空），直接比对明文
  const { data: byCode, error: byCodeError } = await getSupabaseClient()
    .from('invite_codes')
    .select('user_uuid, status, code_hash')
    .eq('code', code)
    .maybeSingle();

  if (byCodeError) {
    throw new DatabaseOperationError('INVITE_LOOKUP_BY_CODE_FAILED', byCodeError.code ?? null);
  }

  if (byCode && !(byCode as Record<string, unknown>).code_hash && (byCode as Record<string, unknown>).status === 'active') {
    // 补写 hash
    const { error: backfillHashError } = await getSupabaseClient()
      .from('invite_codes')
      .update({ code_hash: codeHash })
      .eq('code', code);
    if (backfillHashError) {
      throw new DatabaseOperationError('INVITE_HASH_BACKFILL_FAILED', backfillHashError.code ?? null);
    }
    return (byCode as Record<string, unknown>).user_uuid as string;
  }

  return null;
}

// ====== 会话管理 ======

export async function dbCreateSession(
  userUuid: string,
  tokenHash: string,
  expiresAt: string
): Promise<void> {
  const { error } = await getSupabaseClient()
    .from('sessions')
    .insert({
      user_uuid: userUuid,
      token_hash: tokenHash,
      expires_at: expiresAt,
    });

  if (error) throw new Error(`创建会话失败: ${error.message}`);
}

export async function dbValidateSession(tokenHash: string): Promise<string | null> {
  const { data, error } = await getSupabaseClient()
    .from('sessions')
    .select('user_uuid, expires_at, revoked')
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (error || !data) return null;

  const row = data as unknown as Record<string, unknown>;
  if (row.revoked) return null;
  if (new Date(row.expires_at as string) < new Date()) return null;

  return row.user_uuid as string;
}

export async function dbRevokeSession(tokenHash: string): Promise<void> {
  await getSupabaseClient()
    .from('sessions')
    .update({ revoked: true })
    .eq('token_hash', tokenHash);
}

