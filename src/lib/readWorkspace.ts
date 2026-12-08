import { NoteOperationError, operationDatabaseForUser, publicOperationStatus } from '@/lib/noteOperations';
import type { WorkspaceCollection, WorkspaceItems, WorkspacePage } from '@/shared/workspace';
import type { EmotionInsight, KeyPoint, ThemeColorKey } from '@/shared/domain';

const tables = { notes: 'notes', themes: 'themes', nodes: 'mind_nodes', operations: 'note_operations' } as const;
const columns = {
  notes: 'id,user_id,title,from_voice,audio_duration,cleaned_original,key_points,emotion_insight,content_version,created_at,updated_at',
  themes: 'id,user_id,title,semantic_summary,title_source,color_key,canvas_x,canvas_y,created_at,updated_at',
  nodes: 'id,user_id,note_id,source_item_id,source_type,theme_id,label,detail,canvas_x,canvas_y,node_version,list_order,created_at,updated_at',
  operations: 'operation_id,note_id,stage,version,failed_stage,error_code,retry_count,next_retry_at,created_at,cluster_outcome',
} as const;

function mapItem<K extends WorkspaceCollection>(collection: K, row: Record<string, unknown>): WorkspaceItems[K] {
  const common = { id: row.id as string, userId: row.user_id as string, createdAt: row.created_at as string, updatedAt: row.updated_at as string };
  let item: WorkspaceItems[WorkspaceCollection];
  if (collection === 'notes') item = { ...common, title: row.title as string, fromVoice: row.from_voice as boolean,
    audioDuration: row.audio_duration as string | null, cleanedOriginal: row.cleaned_original as string | null,
    keyPoints: (row.key_points as KeyPoint[]).map(({ id, summary, detail }) => ({ id, summary, detail })),
    emotionInsight: row.emotion_insight as EmotionInsight | null, contentVersion: Number(row.content_version), canEdit: row.can_edit === true };
  else if (collection === 'themes') item = { ...common, title: row.title as string, semanticSummary: row.semantic_summary as string,
    titleSource: row.title_source as 'ai' | 'user', colorKey: row.color_key as ThemeColorKey, canvasX: Number(row.canvas_x), canvasY: Number(row.canvas_y) };
  else if (collection === 'nodes') item = { ...common, noteId: row.note_id as string, sourceItemId: row.source_item_id as string,
    sourceType: 'note_key_point', themeId: row.theme_id as string | null, label: row.label as string, detail: row.detail as string,
    canvasX: Number(row.canvas_x), canvasY: Number(row.canvas_y), version: String(row.node_version), listOrder: Number(row.list_order) };
  else item = publicOperationStatus(row);
  return item as WorkspaceItems[K];
}

export async function readWorkspacePage<K extends WorkspaceCollection>(userId: string, collection: K, offset: number, limit: number): Promise<WorkspacePage<K>> {
  let query = operationDatabaseForUser(userId).from(tables[collection]).select(columns[collection], { count: 'exact' }).eq('user_id', userId);
  if (collection === 'nodes') query = query.eq('source_type', 'note_key_point').not('source_item_id', 'is', null).not('note_id', 'is', null);
  if (collection === 'operations') query = query.not('stage', 'in', '(completed,invalid)');
  const { data, count, error } = await query.order('created_at', { ascending: false })
    .order(collection === 'operations' ? 'operation_id' : 'id', { ascending: true }).range(offset, offset + limit - 1);
  if (error || !data || count === null) throw new NoteOperationError('OPERATION_UNAVAILABLE');
  const rows = data as unknown as Record<string, unknown>[];
  if (collection === 'notes') await markEditReady(userId, rows);
  return { items: rows.map(row => mapItem(collection, row)), total: count, offset,
    nextOffset: offset + rows.length < count ? offset + rows.length : null };
}
async function markEditReady(userId: string, rows: Record<string, unknown>[]): Promise<void> {
  if (!rows.length) return;
  const { data, error } = await operationDatabaseForUser(userId).from('note_operations').select('note_id')
    .eq('user_id', userId).in('note_id', rows.map(row => row.id as string)).in('stage', ['nodes_saved', 'completed']);
  if (error) throw new NoteOperationError('OPERATION_UNAVAILABLE');
  const ready = new Set((data ?? []).map(row => row.note_id));
  rows.forEach(row => { row.can_edit = ready.has(row.id); });
}
export async function readWorkspaceNote(userId: string, noteId: string) {
  const { data, error } = await operationDatabaseForUser(userId).from('notes').select(columns.notes)
    .eq('user_id', userId).eq('id', noteId).maybeSingle();
  if (error) throw new NoteOperationError('OPERATION_UNAVAILABLE');
  if (!data) return null;
  const row = data as Record<string, unknown>;
  await markEditReady(userId, [row]);
  return mapItem('notes', row);
}
