import type { ActivityEvent, MindNode, Note, Theme, ThemeColorKey } from '@/shared/domain';

const userId = '00000000-0000-4000-8000-000000000001';
const noteId = '10000000-0000-4000-8000-000000000001';
const now = '2026-10-20T00:00:00.000Z';

type ThemeSeed = {
  colorKey: ThemeColorKey;
  title: string;
  semanticSummary: string;
  canvasX: number;
  canvasY: number;
};

const themeSeeds: ThemeSeed[] = [
  { colorKey: 'sprout', title: '萌发', semanticSummary: '还在伸展中的新念头。', canvasX: 270, canvasY: 320 },
  { colorKey: 'breeze', title: '留白', semanticSummary: '值得慢下来反复观看的线索。', canvasX: 820, canvasY: 150 },
  { colorKey: 'ember', title: '火种', semanticSummary: '有能量、需要继续追问的判断。', canvasX: 1260, canvasY: 470 },
  { colorKey: 'cocoa', title: '沉淀', semanticSummary: '来自经验和身体感受的观察。', canvasX: 1840, canvasY: 250 },
  { colorKey: 'citrus', title: '转折', semanticSummary: '将模糊体验转成行动入口的想法。', canvasX: 440, canvasY: 1080 },
  { colorKey: 'violet', title: '边界', semanticSummary: '关系、节奏与自我期待的交汇处。', canvasX: 920, canvasY: 820 },
  { colorKey: 'tide', title: '流动', semanticSummary: '不断变化、暂不急于归类的感受。', canvasX: 1500, canvasY: 1130 },
  { colorKey: 'mocha', title: '回响', semanticSummary: '已经多次出现、值得回看的主题。', canvasX: 2100, canvasY: 880 },
];

export const phase1FixtureThemes: Theme[] = themeSeeds.map((seed, index) => ({
  id: `20000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
  userId,
  title: seed.title,
  semanticSummary: seed.semanticSummary,
  titleSource: 'ai',
  colorKey: seed.colorKey,
  canvasX: seed.canvasX,
  canvasY: seed.canvasY,
  createdAt: now,
  updatedAt: now,
}));

const fixtureKeyPoints = [
  ...themeSeeds.flatMap((theme) => [
    { id: `kp-${theme.colorKey}-1`, summary: `${theme.title}的第一条线索`, detail: `${theme.semanticSummary}这是一条用于桌面端视觉验收的静态核心观点。` },
    { id: `kp-${theme.colorKey}-2`, summary: `${theme.title}的延伸观察`, detail: '同一主题内的节点允许以不同尺寸与信息密度出现，但都保留可回溯的核心观点来源。' },
  ]),
  { id: 'kp-scatter-1', summary: '尚未归类的想法', detail: '未归类节点以白色散点呈现，保留独立于主题色的文字语义。' },
  { id: 'kp-scatter-2', summary: '等待靠近的观察', detail: '散点只在本阶段展示，不自动聚类、不生成主题，也不写入数据库。' },
];

export const phase1FixtureNotes: Note[] = [{
  id: noteId,
  userId,
  title: '迁移与画布示例',
  fromVoice: false,
  audioDuration: null,
  cleanedOriginal: null,
  original: '保留的用户原始输入。在桌面端基础阶段，它只作为只读的视觉与交互验收数据，不会被发送到任何服务。',
  keyPoints: fixtureKeyPoints,
  emotionInsight: { id: 'emotion-migrate-1', present: true, valence: 'neutral', summary: '平静观察', detail: '从旧字段迁出的看见自己；它只在 AI Notes 面板中阅读，不进入节点图层。' },
  createdAt: now,
  updatedAt: now,
}];

export const phase1FixtureMindNodes: MindNode[] = [
  ...phase1FixtureThemes.flatMap((theme, index) => {
    const seed = themeSeeds[index];
    const offsets = [[[-108, -40], [116, 46]], [[-55, -112], [94, 80]], [[-120, 45], [76, -100]], [[-38, 120], [118, -58]], [[-116, 20], [96, 96]], [[-72, 106], [112, -72]], [[-126, -28], [80, 108]], [[-30, -122], [126, 48]]][index];
    return [
      {
        id: `30000000-0000-4000-8000-${String(index * 2 + 1).padStart(12, '0')}`,
        userId, noteId, sourceItemId: `kp-${seed.colorKey}-1`, sourceType: 'note_key_point' as const, themeId: theme.id,
        label: `${seed.title}的第一条线索`, detail: `${seed.semanticSummary}这是一条用于桌面端视觉验收的静态核心观点。`,
        canvasX: seed.canvasX + offsets[0][0], canvasY: seed.canvasY + offsets[0][1], version: '1', listOrder: 1, createdAt: now, updatedAt: now,
      },
      {
        id: `30000000-0000-4000-8000-${String(index * 2 + 2).padStart(12, '0')}`,
        userId, noteId, sourceItemId: `kp-${seed.colorKey}-2`, sourceType: 'note_key_point' as const, themeId: theme.id,
        label: `${seed.title}的延伸观察`, detail: '同一主题内的节点允许以不同尺寸与信息密度出现，但都保留可回溯的核心观点来源。',
        canvasX: seed.canvasX + offsets[1][0], canvasY: seed.canvasY + offsets[1][1], version: '1', listOrder: 2, createdAt: now, updatedAt: now,
      },
    ];
  }),
  { id: '30000000-0000-4000-8000-000000000017', userId, noteId, sourceItemId: 'kp-scatter-1', sourceType: 'note_key_point', themeId: null, label: '尚未归类的想法', detail: '未归类节点以白色散点呈现，保留独立于主题色的文字语义。', canvasX: 90, canvasY: 470, version: '1', listOrder: 1, createdAt: now, updatedAt: now },
  { id: '30000000-0000-4000-8000-000000000018', userId, noteId, sourceItemId: 'kp-scatter-2', sourceType: 'note_key_point', themeId: null, label: '等待靠近的观察', detail: '散点只在本阶段展示，不自动聚类、不生成主题，也不写入数据库。', canvasX: 1530, canvasY: 430, version: '1', listOrder: 2, createdAt: now, updatedAt: now },
];

export const phase1FixtureActivityEvents: ActivityEvent[] = [{
  id: '40000000-0000-4000-8000-000000000001',
  userId,
  eventName: 'mindmap_node_auto_added',
  properties: { platform: 'desktop', nodeId: phase1FixtureMindNodes[0].id, themeId: phase1FixtureThemes[0].id, initialState: 'themed' },
  createdAt: now,
}];
