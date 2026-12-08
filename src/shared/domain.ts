export const THEME_COLOR_KEYS = ['sprout', 'breeze', 'ember', 'cocoa', 'citrus', 'violet', 'tide', 'mocha'] as const;
export type ThemeColorKey = (typeof THEME_COLOR_KEYS)[number];

export interface EmotionInsight {
  id: string;
  present: boolean;
  valence: 'positive' | 'negative' | 'neutral';
  summary: string;
  detail: string;
}

export interface KeyPoint { id: string; summary: string; detail: string; type?: import('./keyPointTypes').KeyPointType }

export interface Note {
  id: string;
  userId: string;
  title: string;
  fromVoice: boolean;
  audioDuration: string | null;
  original: string;
  cleanedOriginal: string | null;
  keyPoints: KeyPoint[];
  emotionInsight: EmotionInsight | null;
  createdAt: string;
  updatedAt: string;
}

export interface Theme {
  id: string;
  userId: string;
  title: string;
  semanticSummary: string;
  titleSource: 'ai' | 'user';
  colorKey: ThemeColorKey;
  canvasX: number;
  canvasY: number;
  createdAt: string;
  updatedAt: string;
}

export interface MindNode {
  id: string;
  userId: string;
  noteId: string;
  sourceItemId: string;
  sourceType: 'note_key_point';
  themeId: string | null;
  label: string;
  detail: string;
  canvasX: number;
  canvasY: number;
  version: string;
  listOrder: number;
  createdAt: string;
  updatedAt: string;
}

export const ACTIVITY_EVENT_NAMES = [
  'ai_result_completed', 'ai_result_feedback', 'mindmap_node_auto_added', 'mindmap_node_content_edited',
  'mindmap_node_theme_changed', 'mindmap_node_deleted', 'theme_auto_created', 'theme_renamed',
] as const;
export type ActivityEventName = (typeof ACTIVITY_EVENT_NAMES)[number];
export type Platform = 'desktop' | 'mobile';

type BaseProperties = { platform: Platform; positionBucket?: 'theme_area' | 'scatter_area' | 'outside_canvas' };
export type ActivityEventProperties =
  | (BaseProperties & { resultId: string })
  | (BaseProperties & { resultId: string; rating: 'accurate' | 'partly_accurate' | 'inaccurate' })
  | (BaseProperties & { nodeId: string; themeId: string | null; initialState: 'themed' | 'scatter' })
  | (BaseProperties & { nodeId: string; themeId: string | null; editedFields: 'summary' | 'detail' | 'both' })
  | (BaseProperties & { nodeId: string; fromThemeId: string | null; toThemeId: string | null; changeType: 'theme_to_theme' | 'to_scatter' | 'scatter_to_theme' })
  | (BaseProperties & { nodeId: string; themeId: string | null })
  | (BaseProperties & { themeId: string; source: 'scatter_cluster'; nodeCount: number })
  | (BaseProperties & { themeId: string });

export interface ActivityEvent { id: string; userId: string; eventName: ActivityEventName; properties: ActivityEventProperties; createdAt: string; }
export type CreateThemeDto = Omit<Theme, 'id' | 'createdAt' | 'updatedAt'>;
export type CreateMindNodeDto = Omit<MindNode, 'id' | 'createdAt' | 'updatedAt'>;
export type CreateActivityEventDto = Omit<ActivityEvent, 'id' | 'createdAt'>;

const allowedPropertyKeys = new Set(['platform', 'resultId', 'rating', 'nodeId', 'themeId', 'fromThemeId', 'toThemeId', 'initialState', 'editedFields', 'changeType', 'source', 'nodeCount', 'positionBucket']);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const optionalId = (value: unknown) => value === null || typeof value === 'string';

export function isActivityEventProperties(eventName: ActivityEventName, value: unknown): value is ActivityEventProperties {
  if (!isRecord(value) || !Object.keys(value).every(key => allowedPropertyKeys.has(key)) || (value.platform !== 'desktop' && value.platform !== 'mobile')) return false;
  const id = (name: string) => typeof value[name] === 'string' && value[name].length > 0;
  switch (eventName) {
    case 'ai_result_completed': return id('resultId');
    case 'ai_result_feedback': return id('resultId') && ['accurate', 'partly_accurate', 'inaccurate'].includes(value.rating as string);
    case 'mindmap_node_auto_added': return id('nodeId') && optionalId(value.themeId) && ['themed', 'scatter'].includes(value.initialState as string);
    case 'mindmap_node_content_edited': return id('nodeId') && optionalId(value.themeId) && ['summary', 'detail', 'both'].includes(value.editedFields as string);
    case 'mindmap_node_theme_changed': return id('nodeId') && optionalId(value.fromThemeId) && optionalId(value.toThemeId) && ['theme_to_theme', 'to_scatter', 'scatter_to_theme'].includes(value.changeType as string);
    case 'mindmap_node_deleted': return id('nodeId') && optionalId(value.themeId);
    case 'theme_auto_created': return id('themeId') && value.source === 'scatter_cluster' && Number.isInteger(value.nodeCount) && (value.nodeCount as number) > 0;
    case 'theme_renamed': return id('themeId');
  }
}
