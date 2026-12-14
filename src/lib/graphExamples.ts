// Human-reviewed boundary examples. These IDs never belong to the current request.
const examples = [
  {
    candidates: [
      { id: 'example-1-a', noteId: 'example-note-person', summary: '个人也需要留存资料资产', detail: 'AI深入生活各方面后，个人也需要留存自己的资料资产。', type: '知识观点/概念理解' },
      { id: 'example-1-b', noteId: 'example-note-person', summary: '个人数据化后可与AI结合', detail: '将个人经历、状态和资料存储在个人体系中，与AI智能结合，帮助生活和创造人生价值。', type: '知识观点/概念理解' },
      { id: 'example-1-c', noteId: 'example-note-company', summary: '让AI读懂公司需输入历史资料', detail: '输入公司历史业务资料、数据和员工经验，使AI了解公司历史与现状，帮助员工查询项目和上手工作。', type: '知识观点/概念理解' },
      { id: 'example-1-d', noteId: 'example-note-company', summary: '知识未留存为组织资产则AI转型难', detail: '知识和方法只停留在个体身上、缺乏成体系的组织资产和SOP，会使公司的AI转型困难。', type: '知识观点/概念理解' },
    ],
    groups: [
      { title: '个人数据沉淀与AI辅助生活', semanticSummary: '收纳个人资料、经历和状态的留存及其与AI结合的用途，服务于个人生活与成长，不收纳组织知识管理和企业工作流转型。', candidateIds: ['example-1-a', 'example-1-b'] },
      { title: '企业知识沉淀与AI工作流转型', semanticSummary: '收纳企业业务资料、员工经验和流程的组织化沉淀，以及这些资产如何支持AI参与工作，不收纳个人生活数据积累。', candidateIds: ['example-1-c', 'example-1-d'] },
    ],
  },
  {
    candidates: [
      { id: 'example-2-a', noteId: 'example-note-visual', summary: 'AI多次迭代会保留旧视觉代码而非清除', detail: '多次使用AI开发时，新视觉效果通过新增代码实现并掩盖旧效果代码，而不是清除旧代码。', type: '工作总结/复盘' },
      { id: 'example-2-b', noteId: 'example-note-visual', summary: '新开对话审查并安全清除残留代码', detail: '全部修改完后，新开对话让AI审查并安全清除旧视觉效果残留代码，避免保留技术债。', type: '工作总结/复盘' },
      { id: 'example-2-c', noteId: 'example-note-preview', summary: '单一前端提示词致链路因素无法区分', detail: '前端提示词只有一个，导致API调用、网络、数据传输、数据结构和逻辑等链路因素难以区分，今后应在初始设计中规避。', type: '工作总结/复盘' },
      { id: 'example-2-d', noteId: 'example-note-preview', summary: '确认冒烟测试必要，不因本地无问题省略', detail: '之前考虑过本地正常是否就不需要Preview，现在确认冒烟测试仍然必要。', type: '工作总结/复盘' },
    ],
    groups: [
      { title: 'AI协作开发的质量控制经验', semanticSummary: '收纳AI协作开发中可复用的代码残留风险、审查清理、异常提示设计与部署验证经验，帮助改进开发质量，不收纳具体项目的进度和单次故障经过。', candidateIds: ['example-2-a', 'example-2-b', 'example-2-c', 'example-2-d'] },
    ],
  },
  {
    candidates: [
      { id: 'example-3-a', noteId: 'example-note-hunter', summary: 'Hunter MVP技术收尾做最后测试', detail: 'Hunter MVP开发基本结束，技术上进入收尾阶段，正在做最后测试。', type: '计划/目标/行动方案' },
      { id: 'example-3-b', noteId: 'example-note-hunter', summary: 'Hunter项目preview已部署第四版', detail: 'Hunter项目的Preview部署已经进行到第四个版本。', type: '工作总结/复盘' },
      { id: 'example-3-c', noteId: 'example-note-hunter', summary: 'AI多次迭代会保留旧视觉代码而非清除', detail: '多次使用AI开发时，新视觉效果通过新增代码实现并掩盖旧效果代码，而不是清除旧代码。', type: '工作总结/复盘' },
      { id: 'example-3-d', noteId: 'example-note-hunter', summary: '确认冒烟测试必要，不因本地无问题省略', detail: '之前考虑过本地正常是否就不需要Preview，现在确认冒烟测试仍然必要。', type: '工作总结/复盘' },
      { id: 'example-3-e', noteId: 'example-note-garden', summary: '薄荷浇水应先检查土壤', detail: '种植薄荷时先检查土壤干湿，再决定是否浇水，避免持续积水。', type: '知识观点/概念理解' },
    ],
    groups: [
      { title: 'Hunter测试与部署进展', semanticSummary: '收纳Hunter项目技术收尾、测试安排和Preview部署进展，回顾本次项目推进情况，不收纳跨项目可复用的开发经验。', candidateIds: ['example-3-a', 'example-3-b'] },
      { title: 'AI协作开发的质量控制经验', semanticSummary: '收纳代码迭代残留与部署验证方面可复用的风险认识，帮助改进开发质量，不收纳Hunter的具体进度。', candidateIds: ['example-3-c', 'example-3-d'] },
    ],
  },
];

export function graphExampleMessages(mode: 'match' | 'cluster'): { role: string; content: string }[] {
  return examples.flatMap((example, index) => {
    if (mode === 'cluster') {
      return [
        { role: 'user', content: JSON.stringify({ candidates: example.candidates }) },
        { role: 'assistant', content: JSON.stringify({ groups: example.groups,
          ungroupedIds: example.candidates.filter(point => !example.groups.some(group => group.candidateIds.includes(point.id))).map(point => point.id) }) },
      ];
    }
    // Third matching example has no experience theme: reusable points must return null.
    const themes = example.groups.slice(0, index === 2 ? 1 : undefined).map((group, groupIndex) => ({
      id: `example-theme-${index + 1}-${groupIndex + 1}`, title: group.title, semanticSummary: group.semanticSummary,
    }));
    return [
      { role: 'user', content: JSON.stringify({ points: example.candidates.map(({ id, summary, detail, type }) => ({ id, summary, detail, type })), themes }) },
      { role: 'assistant', content: JSON.stringify({ matches: example.candidates.map(point => {
        const groupIndex = example.groups.findIndex(group => group.candidateIds.includes(point.id));
        return { pointId: point.id, themeId: themes[groupIndex]?.id ?? null };
      }) }) },
    ];
  });
}
