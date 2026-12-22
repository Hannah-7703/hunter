'use client';

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Image from 'next/image';
import type { MindNode, Theme } from '@/shared/domain';
import { nodeDiameter } from '@/shared/canvasPacking';
import { getNodeAsset, getNodeFlowColor, holdingJarAsset, usesLightNodeText } from '@/lib/assetManifest';
import { DEFAULT_VIEWPORT, getBounds, getDensestScatterCenter, getNodeContentLevel, hasDragged, hasVisibleBall, initialViewport, MAX_ZOOM_PERCENT, MIN_ZOOM_PERCENT, scaleToZoomPercent, type CanvasPoint, type CanvasViewport, zoomAt, zoomPercentToScale } from '@/lib/canvasMath';
import { NodeContent } from '@/components/NodeContent';
import { NodeMaterial } from '@/components/NodeMaterial';
import { layoutThemeLabels } from '@/lib/themeLabelLayout';
import { createCanvasGuidance } from '@/lib/canvasGuidance';
import { dropTheme, magnetizedPosition, themeFootprints, type LocationTarget, type NodePosition, type NodeMoveSource, type ThemeFootprint } from '@/shared/nodeEditing';

export type LocationRequest = { targets: LocationTarget[]; cycle: number; pulse?: boolean };

type DesktopCanvasViewportProps = {
  ready: boolean;
  themes: readonly Theme[];
  nodes: readonly MindNode[];
  activeNodeId: string | null;
  previewThemeId: string | null;
  previewScatter: boolean;
  previewCycle: number;
  drawerWidth: number;
  onNodeHover: (node: MindNode) => void;
  onNodeLeave: () => void;
  onOpenRecording: () => void;
  onOpenTyping: () => void;
  onOpenRecords: () => void;
  onOpenSearch: () => void;
  locationRequest: LocationRequest | null;
  editingBlocked: boolean;
  onMoveNode: (node: MindNode, position: NodePosition, source: NodeMoveSource) => Promise<boolean>;
  onNotice: (message: string) => void;
  onDeleteNode: (node: MindNode) => void;
  onInteraction: () => void;
};

export function getNodeDiameter(node: MindNode): number {
  return nodeDiameter(node.id, node.themeId !== null);
}

// Keep event identities stable without retaining stale workspace state in handlers.
// Unrelated parent updates run this small boundary, not the node rendering tree.
export function DesktopCanvasViewport(props: DesktopCanvasViewportProps) {
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; }, [props]);
  const callbacks = useMemo(() => ({
    onNodeHover: (node: MindNode) => latest.current.onNodeHover(node),
    onNodeLeave: () => latest.current.onNodeLeave(),
    onOpenRecording: () => latest.current.onOpenRecording(),
    onOpenTyping: () => latest.current.onOpenTyping(),
    onOpenRecords: () => latest.current.onOpenRecords(),
    onOpenSearch: () => latest.current.onOpenSearch(),
    onMoveNode: (...args: Parameters<DesktopCanvasViewportProps['onMoveNode']>) => latest.current.onMoveNode(...args),
    onDeleteNode: (node: MindNode) => latest.current.onDeleteNode(node),
    onInteraction: () => latest.current.onInteraction(),
    onNotice: (message: string) => latest.current.onNotice(message),
  }), []);
  return <CanvasViewportView {...props} {...callbacks} />;
}

const CanvasViewportView = memo(function CanvasViewportView({ themes, nodes, ready, activeNodeId, previewThemeId, previewScatter, previewCycle, drawerWidth, onNodeHover, onNodeLeave, onOpenRecording, onOpenTyping, onOpenRecords, onOpenSearch, locationRequest, editingBlocked, onMoveNode, onDeleteNode, onInteraction, onNotice }: DesktopCanvasViewportProps) {
  const viewportElement = useRef<HTMLDivElement>(null);
  const transformElement = useRef<HTMLDivElement>(null);
  const dragStart = useRef<CanvasPoint | null>(null);
  const dragOrigin = useRef<CanvasViewport>(DEFAULT_VIEWPORT);
  const isDragging = useRef(false);
  const raf = useRef<number | null>(null);
  const pendingViewport = useRef<CanvasViewport>(DEFAULT_VIEWPORT);
  const [viewport, setViewport] = useState<CanvasViewport>(DEFAULT_VIEWPORT);
  const [zoomEditing, setZoomEditing] = useState(false);
  const [zoomDraft, setZoomDraft] = useState('');
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  const initiallyFitted = useRef(false);
  const [draggedNode, setDraggedNode] = useState<MindNode | null>(null);
  const [magnetTarget, setMagnetTarget] = useState<ThemeFootprint | null>(null);
  const [flowNode, setFlowNode] = useState<MindNode | null>(null);
  const [flowExiting, setFlowExiting] = useState(false);
  const flowExitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [settling, setSettling] = useState<{ id: string; dx: number; dy: number; active: boolean } | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [deletePreview, setDeletePreview] = useState({ show: false, active: false });
  const [holdingActive, setHoldingActive] = useState(false);
  const [heldId, setHeldId] = useState<string | null>(null);
  const heldNode = nodes.find(node => node.id === heldId) ?? null;
  const [holdingDetails, setHoldingDetails] = useState(false);
  const [holdingLanding, setHoldingLanding] = useState(false);
  const holdingZone = useRef<HTMLButtonElement>(null);
  const landingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deleteZone = useRef<HTMLDivElement>(null);
  const nodeDrag = useRef<{ node: MindNode; start: CanvasPoint; origin: CanvasPoint; footprints: ThemeFootprint[]; changed: boolean; next: MindNode; deleting: boolean; holding: boolean; fromHolding: boolean } | null>(null);
  const live = useRef({ themes, nodes });
  useEffect(() => { live.current = { themes, nodes }; }, [themes, nodes]);
  const displayNodes = draggedNode ? nodes.map(node => node.id === draggedNode.id ? draggedNode : node) : nodes;

  const themeById = useMemo(() => new Map(themes.map(theme => [theme.id, theme])), [themes]);
  const themeLabels = useMemo(() => layoutThemeLabels(themes, displayNodes, viewport.scale), [themes, displayNodes, viewport.scale]);
  const bounds = useMemo(() => getBounds([...themes.map(theme => ({ x: theme.canvasX, y: theme.canvasY })), ...nodes.map(node => ({ x: node.canvasX, y: node.canvasY }))]), [nodes, themes]);
  const themedNodes = useMemo(() => nodes.filter(node => node.themeId !== null), [nodes]);
  const balls = useMemo(() => nodes.map(node => ({ x: node.canvasX, y: node.canvasY, radius: getNodeDiameter(node) / 2 })), [nodes]);
  const visibleWidth = canvasSize.width - drawerWidth;

  const scheduleViewport = useCallback((next: CanvasViewport) => {
    const previous = pendingViewport.current;
    if (previous.scale === next.scale && previous.panX === next.panX && previous.panY === next.panY) return;
    pendingViewport.current = next;
    if (raf.current !== null) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = null;
      setViewport(current => {
        const next = pendingViewport.current;
        return current.scale === next.scale && current.panX === next.panX && current.panY === next.panY ? current : next;
      });
    });
  }, []);

  const [guidance] = useState(createCanvasGuidance);
  useEffect(() => guidance.connect({
    pan: scheduleViewport,
    freeze: () => {
      if (!transformElement.current) return;
      const matrix = new DOMMatrixReadOnly(getComputedStyle(transformElement.current).transform);
      scheduleViewport({ scale: matrix.a, panX: matrix.e, panY: matrix.f });
    },
  }), [guidance, scheduleViewport]);
  const { guidedPan, themeId: previewCueThemeId, nodeId: cueNodeId, pulseNodeId } = useSyncExternalStore(
    guidance.subscribe, guidance.getSnapshot, guidance.getServerSnapshot);
  const stopGuidance = guidance.stop;

  useEffect(() => {
    if (!initiallyFitted.current && nodes.length && canvasSize.width && canvasSize.height) {
      initiallyFitted.current = true;
      scheduleViewport(initialViewport(bounds,canvasSize.width,canvasSize.height));
    }
  }, [nodes.length,bounds,canvasSize,scheduleViewport]);

  useEffect(() => {
    const targets: (LocationTarget | { kind: 'scatters'; id: string })[] = locationRequest?.targets
      ?? (previewThemeId ? [{ kind: 'theme', id: previewThemeId }] : previewScatter ? [{ kind: 'scatters', id: '' }] : []);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    guidance.start(index => {
      if (editingBlocked || nodeDrag.current || visibleWidth <= 0 || !canvasSize.height) return undefined;
      const target = targets[index];
      if (!target) return undefined;
      const current = live.current;
      const node = target.kind === 'node' ? current.nodes.find(node => node.id === target.id) : null;
      const points = current.nodes.filter(node => node.themeId === (target.kind === 'scatters' ? null : target.id)).map(node => ({ x: node.canvasX, y: node.canvasY }));
      const bounds = getBounds(points);
      const center = target.kind === 'node' ? node && { x: node.canvasX, y: node.canvasY }
        : target.kind === 'scatters' ? getDensestScatterCenter(points) : bounds && { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
      if (!center) return null;
      const scale = pendingViewport.current.scale;
      const alreadyVisible = !!node && hasVisibleBall([{ ...center, radius: getNodeDiameter(node) / 2 }], pendingViewport.current, visibleWidth, canvasSize.height);
      const shouldPan = !locationRequest?.pulse || !alreadyVisible;
      return { kind: target.kind, id: target.id, pulse: !!locationRequest?.pulse, animate: !reduce,
        viewport: shouldPan ? { scale, panX: visibleWidth / 2 - center.x * scale, panY: canvasSize.height / 2 - center.y * scale } : null };
    });
    return guidance.cancel;
  }, [previewThemeId, previewScatter, previewCycle, locationRequest, visibleWidth, canvasSize.height, editingBlocked, guidance]);
  useEffect(() => {
    const hide = () => { if (document.hidden) stopGuidance(); };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); };
  }, [stopGuidance]);

  useEffect(() => () => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    if (settleTimer.current !== null) clearTimeout(settleTimer.current);
    if (flowExitTimer.current !== null) clearTimeout(flowExitTimer.current);
    if (landingTimer.current !== null) clearTimeout(landingTimer.current);
  }, []);

  useEffect(() => {
    const element = viewportElement.current;
    if (!element) return;
    const updateSize = () => setCanvasSize(current => current.width === element.clientWidth && current.height === element.clientHeight
      ? current : { width: element.clientWidth, height: element.clientHeight });
    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = viewportElement.current;
    if (!element) return;
    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      stopGuidance(); onInteraction();
      const rect = element.getBoundingClientRect();
      const percent = scaleToZoomPercent(pendingViewport.current.scale) + (event.deltaY > 0 ? -10 : 10);
      scheduleViewport(zoomAt(pendingViewport.current, event.clientX - rect.left, event.clientY - rect.top, zoomPercentToScale(percent)));
    };
    element.addEventListener('wheel', handleWheel, { passive: false });
    return () => element.removeEventListener('wheel', handleWheel);
  }, [scheduleViewport, stopGuidance, onInteraction]);

  const returnToNodes = useCallback(() => {
    stopGuidance(); onInteraction();
    const candidates = themedNodes.length > 0 ? themedNodes : nodes;
    if (!candidates.length || visibleWidth <= 0 || canvasSize.height <= 0) return;
    const { scale, panX, panY } = pendingViewport.current;
    const centerX = visibleWidth / 2, centerY = canvasSize.height / 2;
    const currentX = (centerX - panX) / scale, currentY = (centerY - panY) / scale;
    const distance = (node: MindNode) => (node.canvasX - currentX) ** 2 + (node.canvasY - currentY) ** 2;
    const nearest = candidates.reduce((best, node) => distance(node) < distance(best) ? node : best);
    scheduleViewport({ scale, panX: centerX - nearest.canvasX * scale, panY: centerY - nearest.canvasY * scale });
  }, [scheduleViewport, nodes, themedNodes, visibleWidth, canvasSize.height, stopGuidance, onInteraction]);

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    if (event.target !== event.currentTarget && event.target !== transformElement.current) return;
    stopGuidance(); onInteraction();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStart.current = { x: event.clientX, y: event.clientY };
    dragOrigin.current = pendingViewport.current;
    isDragging.current = false;
  }

  function beginHeldDrag(event: React.PointerEvent<HTMLElement>) {
    if (event.button !== 0 || !heldNode || editingBlocked || (event.target as HTMLElement).closest('button.holding-cancel')) return;
    const canvasElement = viewportElement.current;
    if (!canvasElement) return;
    event.preventDefault(); stopGuidance(); onInteraction();
    if (settleTimer.current !== null) { clearTimeout(settleTimer.current); settleTimer.current = null; }
    if (flowExitTimer.current !== null) { clearTimeout(flowExitTimer.current); flowExitTimer.current = null; }
    setSettling(null); setDraggedNode(null); setMagnetTarget(null); setFlowNode(null); setFlowExiting(false);
    const viewportRect = canvasElement.getBoundingClientRect();
    const current = pendingViewport.current;
    const origin = { x: (event.clientX - viewportRect.left - current.panX) / current.scale, y: (event.clientY - viewportRect.top - current.panY) / current.scale };
    nodeDrag.current = { node: heldNode, next: heldNode, origin, start: { x: event.clientX, y: event.clientY }, footprints: themeFootprints(themes, nodes, heldNode.id), changed: false, deleting: false, holding: false, fromHolding: true };
    canvasElement.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const drag = nodeDrag.current;
    if (drag) {
      if (!drag.changed && !hasDragged(drag.start, { x: event.clientX, y: event.clientY })) return;
      drag.changed = true; isDragging.current = true;
      if (drag.fromHolding) setHoldingDetails(false);
      const x = drag.origin.x + (event.clientX - drag.start.x) / pendingViewport.current.scale;
      const y = drag.origin.y + (event.clientY - drag.start.y) / pendingViewport.current.scale;
      drag.next = { ...drag.node, canvasX: x, canvasY: y, themeId: dropTheme(drag.node, x, y, drag.footprints) };
      const nearBottom = event.clientY >= window.innerHeight - 184;
      const rect = deleteZone.current?.getBoundingClientRect();
      drag.deleting = nearBottom && !!rect && event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
      const jarRect = holdingZone.current?.getBoundingClientRect();
      drag.holding = !!jarRect && event.clientX >= jarRect.left && event.clientX <= jarRect.right && event.clientY >= jarRect.top && event.clientY <= jarRect.bottom;
      setHoldingActive(drag.holding);
      const target = !drag.deleting && !drag.holding && (drag.fromHolding || drag.next.themeId !== drag.node.themeId) ? drag.footprints.find(theme => theme.id === drag.next.themeId) ?? null : null;
      setMagnetTarget(target); setFlowNode(target ? drag.next : null);
      setDraggedNode(drag.next); setDeletePreview({ show: nearBottom, active: drag.deleting });
      event.preventDefault(); return;
    }
    const start = dragStart.current;
    if (!start) return;
    const current = { x: event.clientX, y: event.clientY };
    if (!isDragging.current && !hasDragged(start, current)) return;
    isDragging.current = true;
    event.preventDefault();
    scheduleViewport({ ...dragOrigin.current, panX: dragOrigin.current.panX + current.x - start.x, panY: dragOrigin.current.panY + current.y - start.y });
  }

  function onPointerUp(event: React.PointerEvent<HTMLDivElement>) {
    const drag = nodeDrag.current;
    if (drag) {
      nodeDrag.current = null; setDeletePreview({ show: false, active: false }); setHoldingActive(false);
      if (event.type !== 'pointercancel' && drag.changed && !drag.deleting && !drag.holding && drag.next.themeId && (drag.fromHolding || drag.next.themeId !== drag.node.themeId)) {
        setFlowExiting(true);
        if (flowExitTimer.current !== null) clearTimeout(flowExitTimer.current);
        flowExitTimer.current = setTimeout(() => { setMagnetTarget(null); setFlowNode(null); setFlowExiting(false); flowExitTimer.current = null; }, 150);
      } else { setMagnetTarget(null); setFlowNode(null); setFlowExiting(false); }
      if (event.type !== 'pointercancel' && drag.changed) {
        if (drag.holding) {
          setDraggedNode(null);
          if (heldNode && heldNode.id !== drag.node.id) onNotice('糖果罐中已有节点，请先移出或取消暂存');
          else {
            setHeldId(drag.node.id); setHoldingDetails(false); setHoldingLanding(true);
            if (landingTimer.current !== null) clearTimeout(landingTimer.current);
            landingTimer.current = setTimeout(() => { setHoldingLanding(false); landingTimer.current = null; }, 420);
          }
        }
        else if (drag.deleting) { setDraggedNode(null); onDeleteNode(drag.node); }
        else if (drag.fromHolding && drag.next.themeId === null) { setDraggedNode(null); onNotice('请拖入一个主题，节点已留在糖果罐中'); }
        else {
          const final = magnetizedPosition(drag.node, { themeId: drag.next.themeId, canvasX: drag.next.canvasX, canvasY: drag.next.canvasY }, drag.footprints, pendingViewport.current.scale);
          const dx = (drag.next.canvasX - final.canvasX) * pendingViewport.current.scale;
          const dy = (drag.next.canvasY - final.canvasY) * pendingViewport.current.scale;
          if ((dx || dy) && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            setDraggedNode({ ...drag.next, ...final }); setSettling({ id: drag.node.id, dx, dy, active: false });
            requestAnimationFrame(() => setSettling(current => current?.id === drag.node.id ? { ...current, active: true } : current));
            if (settleTimer.current !== null) clearTimeout(settleTimer.current);
            settleTimer.current = setTimeout(() => { setDraggedNode(null); setSettling(null); settleTimer.current = null; }, 210);
          } else { setDraggedNode(null); setSettling(null); }
          void onMoveNode(drag.node, final, drag.fromHolding ? 'holding' : 'canvas').then(saved => { if (saved && drag.fromHolding) { setHeldId(null); setHoldingDetails(false); } });
        }
      } else { setDraggedNode(null); setSettling(null); if (drag.fromHolding && event.type !== 'pointercancel') setHoldingDetails(true); }
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    dragStart.current = null;
    isDragging.current = false;
  }

  const shouldOfferReturn = ready && balls.length > 0 && visibleWidth > 0 && canvasSize.height > 0
    && !hasVisibleBall(balls, viewport, visibleWidth, canvasSize.height);

  function applyZoomDraft() {
    setZoomEditing(false);
    if (!/^[0-9]{1,3}$/.test(zoomDraft)) return;
    const percent = Number(zoomDraft);
    if (percent < MIN_ZOOM_PERCENT || percent > MAX_ZOOM_PERCENT) return;
    stopGuidance(); onInteraction();
    scheduleViewport(zoomAt(pendingViewport.current, canvasSize.width / 2, canvasSize.height / 2, zoomPercentToScale(percent)));
  }
  function stepZoom(delta: number) {
    stopGuidance(); onInteraction();
    const percent = scaleToZoomPercent(pendingViewport.current.scale) + delta;
    scheduleViewport(zoomAt(pendingViewport.current, canvasSize.width / 2, canvasSize.height / 2, zoomPercentToScale(percent)));
  }

  return (
    <section className="canvas-shell" aria-label="灵感画布">
      <div className="desktop-canvas" ref={viewportElement} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
        <div className={`canvas-transform${guidedPan ? ' canvas-transform--guided' : ''}`} ref={transformElement} style={{ transform: `translate(${viewport.panX}px, ${viewport.panY}px) scale(${viewport.scale})` }}>
          {displayNodes.map(node => {
            const theme = node.themeId ? themeById.get(node.themeId) ?? null : null;
            const isScatter = theme === null;
            const diameter = getNodeDiameter(node);
            return <button className={`canvas-node${heldNode?.id === node.id && draggedNode?.id !== node.id ? ' canvas-node--held' : ''}${isScatter ? ' canvas-node--scatter' : ''}${activeNodeId === node.id ? ' canvas-node--active' : ''}${pulseNodeId === node.id ? ' canvas-node--pulse' : ''}${settling?.id === node.id && settling.active ? ' canvas-node--settling' : ''}`} key={node.id} type="button" tabIndex={0} data-node-id={node.id} data-theme-id={node.themeId ?? undefined} aria-label={isScatter ? `散点：${node.label}` : node.label} style={{ left: node.canvasX - diameter / 2, top: node.canvasY - diameter / 2, width: diameter, height: diameter, transform: settling?.id === node.id ? `translate(${settling.active ? 0 : settling.dx / viewport.scale}px,${settling.active ? 0 : settling.dy / viewport.scale}px)` : undefined }}
              onFocus={() => { if (!editingBlocked) onNodeHover(node); }} onBlur={onNodeLeave}
              onKeyDown={event => { if ((event.key === 'Delete' || event.key === 'Backspace') && !editingBlocked) { event.preventDefault(); onDeleteNode(node); } }}
              onPointerDown={event => {
                if (event.button !== 0 || editingBlocked || heldNode?.id === node.id) return;
                if (settleTimer.current !== null) { clearTimeout(settleTimer.current); settleTimer.current = null; }
                if (flowExitTimer.current !== null) { clearTimeout(flowExitTimer.current); flowExitTimer.current = null; }
                setSettling(null); setDraggedNode(null); setMagnetTarget(null); setFlowNode(null); setFlowExiting(false);
                event.stopPropagation(); stopGuidance(); onInteraction(); onNodeLeave();
                viewportElement.current?.setPointerCapture(event.pointerId);
                nodeDrag.current = { node, next: node, origin: { x: node.canvasX, y: node.canvasY }, footprints: themeFootprints(themes, nodes, node.id), start: { x: event.clientX, y: event.clientY }, changed: false, deleting: false, holding: false, fromHolding: false };
              }} onPointerEnter={event => { if (event.pointerType === 'mouse' && !isDragging.current && !guidance.getSnapshot().guidedPan) onNodeHover(node); }} onPointerLeave={onNodeLeave}>
              <NodeMaterial alt="" asset={getNodeAsset(node.id, theme?.colorKey ?? null)} size={diameter} />
            </button>;
          })}
        </div>
        <div className={`node-text-layer${guidedPan ? ' node-text-layer--guided' : ''}`} aria-hidden="true" style={{ transform: `translate(${viewport.panX}px, ${viewport.panY}px)` }}>
          {themeLabels.map(label => <div className={`theme-anchor${label.placement === 'above' ? ' theme-anchor--above' : ''}`} key={label.id} style={{ left: label.x, top: label.y, width: label.width }}><span>{themeById.get(label.id)?.title}</span></div>)}
          {magnetTarget && flowNode && <NodeAbsorptionFlow key={magnetTarget.id} node={flowNode} target={magnetTarget} scale={viewport.scale} color={getNodeFlowColor(getNodeAsset(flowNode.id, themeById.get(magnetTarget.id)?.colorKey ?? null))} exiting={flowExiting} />}
          {themes.map(theme => previewCueThemeId === theme.id && <i className="theme-preview-cue" key={`preview-cue-${theme.id}`} style={{ left: theme.canvasX * viewport.scale, top: theme.canvasY * viewport.scale + viewport.scale * 6 + 6 }} />)}
          {nodes.filter(node => node.id === cueNodeId).map(node => <i key={`node-cue-${node.id}`} className="theme-preview-cue" style={{ left: node.canvasX * viewport.scale + getNodeDiameter(node) * viewport.scale / 2 + 8, top: node.canvasY * viewport.scale }} />)}
          {displayNodes.map(node => {
            if (heldNode?.id === node.id && draggedNode?.id !== node.id) return null;
            const diameter = getNodeDiameter(node);
            const level = getNodeContentLevel(viewport.scale, diameter);
            if (level === 'material') return null;
            const asset = getNodeAsset(node.id, node.themeId ? themeById.get(node.themeId)?.colorKey ?? null : null);
            return <div className={`node-text-overlay${usesLightNodeText(asset) ? ' node-text-overlay--light' : ''}${pulseNodeId === node.id ? ' node-text-overlay--pulse' : ''}${settling?.id === node.id && settling.active ? ' node-text-overlay--settling' : ''}`} key={node.id} style={{ left: (node.canvasX - diameter / 2) * viewport.scale, top: (node.canvasY - diameter / 2) * viewport.scale, width: diameter * viewport.scale, height: diameter * viewport.scale, transform: settling?.id === node.id ? `translate(${settling.active ? 0 : settling.dx}px,${settling.active ? 0 : settling.dy}px)` : undefined, '--node-size': `${diameter * viewport.scale}px` } as React.CSSProperties}><NodeContent node={node} level={level} isScatter={node.themeId === null} /></div>;
          })}
        </div>
        {ready && nodes.length === 0 && <p className="canvas-empty">还没有可展示的核心观点。</p>}
        {shouldOfferReturn && <button className="return-to-themes" type="button" onClick={returnToNodes} style={drawerWidth > 0 ? { left: visibleWidth / 2 } : undefined}>
          <span aria-hidden="true">←</span> {themedNodes.length > 0 ? '回到主题球位置' : '回到散点位置'}
        </button>}
      </div>
      <div className={`node-action-dock${deletePreview.show ? ' node-action-dock--open' : ''}`}>
        <div className="holding-control"
          onPointerEnter={event => { if (event.pointerType === 'mouse' && !event.buttons && heldNode) setHoldingDetails(true); }}
          onPointerLeave={event => { if (event.pointerType === 'mouse' && !nodeDrag.current?.fromHolding) setHoldingDetails(false); }}
          onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setHoldingDetails(false); }}
          onKeyDown={event => { if (event.key === 'Escape') { setHoldingDetails(false); holdingZone.current?.focus(); } }}>
          <button ref={holdingZone} type="button" className={`holding-jar${holdingActive ? ' holding-jar--active' : ''}${heldNode ? ' holding-jar--occupied' : ''}${holdingLanding ? ' holding-jar--landing' : ''}`} aria-label={heldNode ? `查看或拖出暂存节点：${heldNode.label}` : '糖果罐：拖入节点暂存'} aria-expanded={!!heldNode && holdingDetails} aria-describedby={!heldNode && !draggedNode && ready ? 'holding-empty-hint' : undefined}
            onClick={event => { if (event.detail === 0 && heldNode) setHoldingDetails(open => !open); }}
            onPointerDown={beginHeldDrag}>
            <span className="holding-jar-art" aria-hidden="true">
              <span className="holding-jar-mouth" />
              <Image className="holding-jar-body" src={holdingJarAsset} width={1280} height={1280} alt="" draggable={false} unoptimized />
              <Image className="holding-jar-lid" src={holdingJarAsset} width={1280} height={1280} alt="" draggable={false} unoptimized />
              <Image className="holding-jar-bow" src={holdingJarAsset} width={1280} height={1280} alt="" draggable={false} unoptimized />
            </span>
            {heldNode && <span className="holding-jar-count">1</span>}
          </button>
          {!heldNode && !draggedNode && ready && <div id="holding-empty-hint" className="holding-empty-hint" role="tooltip"><span>要调整主题的节点球可以暂时放在我这里哦~</span></div>}
          {heldNode && holdingDetails && !draggedNode && <section className="holding-details" aria-label="暂存节点详情">
            <div className="holding-bubble-surface">
              <article className="context-row note-readonly" tabIndex={0} aria-label={`拖动暂存节点：${heldNode.label}`} onPointerDown={beginHeldDrag}><strong>{heldNode.label}</strong><p>{heldNode.detail}</p></article>
              <button type="button" className="holding-cancel" disabled={editingBlocked} onClick={() => { setHeldId(null); setHoldingDetails(false); }}>取消暂存</button>
            </div>
          </section>}
        </div>
        <div ref={deleteZone} className={`delete-zone${deletePreview.show ? ' show' : ''}${deletePreview.active ? ' active' : ''}`} role="img" aria-hidden={!deletePreview.show} aria-label="拖入后确认移除节点"><span className="delete-bin" /></div>
      </div>
      <nav className="canvas-controls" aria-label="画布缩放控制">
        <div className="canvas-zoom-group">
          <CornerRefraction gradientId="zoom-control-refraction" />
          <button type="button" aria-label="缩小" onClick={() => stepZoom(-10)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14" /></svg></button>
          <span className="canvas-zoom-value"><input aria-label="缩放比例" inputMode="numeric" maxLength={3} value={zoomEditing ? zoomDraft : String(scaleToZoomPercent(viewport.scale))}
            onFocus={() => { setZoomEditing(true); setZoomDraft(String(scaleToZoomPercent(pendingViewport.current.scale))); }}
            onChange={event => setZoomDraft(event.target.value)} onBlur={applyZoomDraft}
            onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { setZoomDraft(''); event.currentTarget.blur(); } }} /><span aria-hidden="true">%</span></span>
          <button type="button" aria-label="放大" onClick={() => stepZoom(10)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg></button>
        </div>
      </nav>
      <nav className="bottom-tools" aria-label="记录入口">
        <ToolButton label="录音展示" onClick={onOpenRecording} icon={<><rect x="8" y="3" width="8" height="12" rx="4" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7" /></>} />
        <ToolButton label="文字输入展示" onClick={onOpenTyping} icon={<><path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" /></>} />
        <ToolButton label="打开记录库" onClick={onOpenRecords} icon={<><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M9 3v18M12 8h4M12 12h4" /></>} />
        <ToolButton label="搜索观点" onClick={onOpenSearch} icon={<><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5" /></>} />
      </nav>
    </section>
  );
});

function NodeAbsorptionFlow({ node, target, scale, color, exiting }: { node: MindNode; target: ThemeFootprint; scale: number; color: string; exiting: boolean }) {
  const dx = target.x - node.canvasX, dy = target.y - node.canvasY;
  const screenDistance = Math.hypot(dx, dy) * scale;
  const diameter = getNodeDiameter(node) * scale;
  const radius = Math.max(8, diameter / 2 - 2);
  const spread = Math.PI * 35 / 180;
  const startX = radius * Math.cos(spread);
  const startY = radius * Math.sin(spread);
  const endX = Math.min(screenDistance, radius + 48);
  const travel = endX - startX;
  const style = {
    left: node.canvasX * scale,
    top: node.canvasY * scale,
    transform: `rotate(${Math.atan2(dy, dx) * 180 / Math.PI}deg)`,
    '--flow-color': color,
    '--flow-size': `${diameter}px`,
  } as React.CSSProperties;
  return <div className={`node-absorption-flow${exiting ? ' node-absorption-flow--exiting' : ''}`} style={style}>
    <i className="node-absorption-halo" />
    {travel >= 8 && [-1, 1].map((side, lane) => <span className="node-absorption-stream" key={side} style={{
      '--flow-start-x': `${startX}px`, '--flow-start-y': `${side * startY}px`,
      '--flow-mid-x': `${startX + travel * .55}px`, '--flow-mid-y': `${side * startY * .55}px`,
      '--flow-end-x': `${endX}px`, '--flow-end-y': `${side * Math.min(4, startY * .2)}px`,
    } as React.CSSProperties}>
      {[0, 1, 2].map(index => <i className="node-absorption-bubble" key={index} style={{ animationDelay: `${-index * 93 - lane * 47}ms` }} />)}
    </span>)}
  </div>;
}

function CornerRefraction({ gradientId }: { gradientId: string }) {
  return <svg className="control-corner-refraction" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id={gradientId} x1="70" y1="100" x2="100" y2="70" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#81daf3" stopOpacity=".48" /><stop offset=".48" stopColor="#bcb8fa" stopOpacity=".4" /><stop offset="1" stopColor="#f2a8d7" stopOpacity=".5" /></linearGradient></defs><path d="M70 99C87 99 99 87 99 70" fill="none" stroke={`url(#${gradientId})`} strokeWidth="1.45" strokeLinecap="round" /></svg>;
}

function ToolButton({ label, onClick, icon }: { label: string; onClick: () => void; icon: React.ReactNode }) {
  return <button className="tool-button glass-tool" type="button" aria-label={label} title={label} onClick={onClick}><span className="record-rim" aria-hidden="true" /><span className="record-inner-rim" aria-hidden="true" /><span className="record-glass" aria-hidden="true" /><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icon}</svg></button>;
}
