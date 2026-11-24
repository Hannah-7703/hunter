import { chooseThemeColor, placeCircle, type Circle, type ColoredCenter } from './automaticLayout';
import { newCandidates, scatterCandidates, type ClusterResult, type GraphCandidate, type GraphSnapshot, type ThemeMatch } from './graphAnalysis';
import type { ThemeColorKey } from './domain';
import { nodeRadius, packTheme, NODE_GAP, THEME_GAP } from './canvasPacking';

export interface PlannedNode {
  id: string; noteId: string; sourceItemId: string; label: string; detail: string;
  themeId: string | null; x: number; y: number; isNew: boolean;
}
export interface PlannedTheme { id: string; title: string; semanticSummary: string; colorKey: ThemeColorKey; x: number; y: number }
export interface GraphPlan { nodes: PlannedNode[]; themes: PlannedTheme[]; relocations: { id: string; x: number; y: number }[]; hasCluster: boolean }

/** Only surviving, unchanged scatter candidates may be relocated from a cached result. */
export function retainValidClusterGroups(result: ClusterResult, captured: readonly GraphCandidate[], current: readonly GraphCandidate[]): ClusterResult {
  const old = new Map(captured.map(item => [item.id, item]));
  const valid = new Set(current.filter(item => {
    const prior = old.get(item.id);
    return prior && prior.nodeId === item.nodeId && prior.noteId === item.noteId && prior.summary === item.summary && prior.detail === item.detail;
  }).map(item => item.id));
  const groups = result.groups.map(group => ({ ...group, candidateIds: group.candidateIds.filter(id => valid.has(id)) })).filter(group => group.candidateIds.length >= 2);
  const grouped = new Set(groups.flatMap(group => group.candidateIds));
  return { groups, ungroupedIds: current.filter(item => !grouped.has(item.id)).map(item => item.id) };
}

export function buildGraphPlan(snapshot: GraphSnapshot, phase: 'initial' | 'cluster', matches: readonly ThemeMatch[], cluster: ClusterResult | null, themeSeed: string): GraphPlan {
  const fresh = phase === 'initial' ? newCandidates(snapshot) : [];
  const all = [...fresh, ...scatterCandidates(snapshot)];
  const candidates = new Map(all.map(item => [item.id, item]));
  const plannedThemes: PlannedTheme[] = [];
  const assignment = new Map<string, string | null>(matches.map(item => [item.pointId, item.themeId]));
  const recollected = new Set(cluster?.groups.flatMap(group => group.candidateIds) ?? []);
  const occupied: Circle[] = snapshot.nodes.filter(node => !recollected.has(node.sourceItemId))
    .map(node => ({ id: node.id, x: node.canvasX, y: node.canvasY, radius: nodeRadius(node.id, node.themeId !== null) }));
  const owner = new Map(snapshot.nodes.map(node => [node.id, node.themeId]));
  const packedPositions = new Map<string, Circle>();
  const centers: ColoredCenter[] = snapshot.themes.map(theme => ({ id: theme.id, x: theme.canvasX, y: theme.canvasY, colorKey: theme.colorKey }));
  const footprints: Circle[] = snapshot.themes.map(theme => ({
    id: theme.id, x: theme.canvasX, y: theme.canvasY,
    radius: Math.max(180, ...snapshot.nodes.filter(node => node.themeId === theme.id)
      .map(node => Math.hypot(node.canvasX - theme.canvasX, node.canvasY - theme.canvasY) + nodeRadius(node.id, true))),
  }));
  for (const [index, group] of (cluster?.groups ?? []).entries()) {
    const id = `${themeSeed}:theme:${index}`;
    const memberIds = group.candidateIds.map(candidateId => {
      const candidate = candidates.get(candidateId);
      if (!candidate) throw new Error('GRAPH_INVALID_RESPONSE');
      return candidate.nodeId;
    });
    const packed = packTheme(memberIds);
    const location = placeCircle(id, packed.radius, { x: 0, y: 0 }, [...footprints, ...occupied], THEME_GAP);
    for (const member of packed.nodes) packedPositions.set(member.id, { ...member, x: member.x + location.x, y: member.y + location.y });
    const colorKey = chooseThemeColor(id, location, centers);
    const theme = { id, title: group.title, semanticSummary: group.semanticSummary, colorKey, x: location.x, y: location.y };
    plannedThemes.push(theme); centers.push(theme); footprints.push(location);
    for (const candidateId of group.candidateIds) {
      if (!candidates.has(candidateId)) throw new Error('GRAPH_INVALID_RESPONSE');
      assignment.set(candidateId, id);
    }
  }
  const toPlace = [...fresh, ...all.filter(item => !item.isNew && recollected.has(item.id))];
  const nodes: PlannedNode[] = [];
  // Keep the invisible center empty and reserve room for neighboring clusters.
  const centerGuards: Circle[] = centers.map(center => ({ ...center, radius: 40 }));
  for (const candidate of toPlace) {
    const themeId = assignment.get(candidate.id) ?? null;
    const center = themeId ? centers.find(theme => theme.id === themeId) : null;
    if (themeId && !center) throw new Error('GRAPH_INVALID_RESPONSE');
    const scatterOrigin = { x: Math.max(0, ...footprints.map(c => c.x + c.radius)) + 320, y: 0 };
    const obstacles = themeId
      ? [...occupied.filter(circle => owner.get(circle.id) === themeId || owner.get(circle.id) === null), ...centerGuards.filter(guard => guard.id === themeId)]
      : [...occupied, ...footprints];
    const position = packedPositions.get(candidate.nodeId)
      ?? placeCircle(candidate.nodeId, nodeRadius(candidate.nodeId, Boolean(themeId)), center ?? scatterOrigin, obstacles, NODE_GAP);
    occupied.push(position);
    owner.set(candidate.nodeId, themeId);
    const footprint = footprints.find(theme => theme.id === themeId);
    if (footprint) footprint.radius = Math.max(footprint.radius, Math.hypot(position.x - footprint.x, position.y - footprint.y) + position.radius);
    nodes.push({ id: candidate.nodeId, noteId: candidate.noteId, sourceItemId: candidate.id, label: candidate.summary,
      detail: candidate.detail, themeId, x: position.x, y: position.y, isNew: candidate.isNew });
  }
  const allThemes = [...snapshot.themes.map(theme => ({ id: theme.id, x: theme.canvasX, y: theme.canvasY })),
    ...plannedThemes.map(theme => ({ id: theme.id, x: theme.x, y: theme.y }))];
  const growing = new Set(nodes.filter(node => node.themeId).map(node => node.themeId));
  const ordered = [...allThemes].sort((a, b) => Number(growing.has(b.id)) - Number(growing.has(a.id)) || a.id.localeCompare(b.id, 'en'));
  const placed: Circle[] = snapshot.nodes.filter(node => node.themeId === null && !recollected.has(node.sourceItemId))
    .map(node => ({ id: node.id, x: node.canvasX, y: node.canvasY, radius: nodeRadius(node.id, false) }));
  const relocations: GraphPlan['relocations'] = [];
  for (const theme of ordered) {
    const existing = snapshot.nodes.filter(node => node.themeId === theme.id && !recollected.has(node.sourceItemId));
    const incoming = nodes.filter(node => node.themeId === theme.id);
    const radius = Math.max(180, ...existing.map(node => Math.hypot(node.canvasX - theme.x, node.canvasY - theme.y) + nodeRadius(node.id, true)),
      ...incoming.map(node => Math.hypot(node.x - theme.x, node.y - theme.y) + nodeRadius(node.id, true)));
    const location = placeCircle(theme.id, radius, theme, placed, THEME_GAP);
    const dx = location.x - theme.x, dy = location.y - theme.y;
    placed.push(location);
    if (!dx && !dy) continue;
    const plannedTheme = plannedThemes.find(item => item.id === theme.id);
    if (plannedTheme) { plannedTheme.x += dx; plannedTheme.y += dy; }
    else relocations.push({ id: theme.id, x: location.x, y: location.y });
    for (const node of nodes.filter(item => item.themeId === theme.id)) { node.x += dx; node.y += dy; }
  }
  return { nodes, themes: plannedThemes, relocations, hasCluster: cluster !== null };
}
