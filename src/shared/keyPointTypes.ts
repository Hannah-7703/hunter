export const KEY_POINT_TYPES = [
  '项目/产品/创业 idea', '知识观点/概念理解', '工作总结/复盘', '生活感悟/情绪反思',
  '决策困惑/选择比较', '计划/目标/行动方案', '问题求解/故障排查', '会议/对话/反馈记录',
  '内容摘记/创作构思', '灵感碎片/其他混合内容',
] as const;

export type KeyPointType = (typeof KEY_POINT_TYPES)[number];

export function isKeyPointType(value: unknown): value is KeyPointType {
  return KEY_POINT_TYPES.some(type => type === value);
}
