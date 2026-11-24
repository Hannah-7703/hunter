'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MindNode, Theme } from '@/shared/domain';
import { nodeDiameter } from '@/shared/canvasPacking';
import { getNodeAsset, usesLightNodeText } from '@/lib/assetManifest';
import { DEFAULT_VIEWPORT, getBounds, getDensestScatterCenter, getNodeContentLevel, hasDragged, hasVisibleBall, initialViewport, type CanvasPoint, type CanvasViewport, zoomAt } from '@/lib/canvasMath';
import { NodeContent } from '@/components/NodeContent';
import { NodeMaterial } from '@/components/NodeMaterial';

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
};

export function getNodeDiameter(node: MindNode): number {
  return nodeDiameter(node.id, node.themeId !== null);
}

export function DesktopCanvasViewport({ themes, nodes, ready, activeNodeId, previewThemeId, previewScatter, previewCycle, drawerWidth, onNodeHover, onNodeLeave, onOpenRecording, onOpenTyping, onOpenRecords }: DesktopCanvasViewportProps) {
  const viewportElement = useRef<HTMLDivElement>(null);
  const transformElement = useRef<HTMLDivElement>(null);
  const dragStart = useRef<CanvasPoint | null>(null);
  const dragOrigin = useRef<CanvasViewport>(DEFAULT_VIEWPORT);
  const isDragging = useRef(false);
  const raf = useRef<number | null>(null);
  const pendingViewport = useRef<CanvasViewport>(DEFAULT_VIEWPORT);
  const [viewport, setViewport] = useState<CanvasViewport>(DEFAULT_VIEWPORT);
  const [guidedPan, setGuidedPan] = useState(false);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  const [previewCueThemeId, setPreviewCueThemeId] = useState<string | null>(null);
  const initiallyFitted = useRef(false);

  const themeById = useMemo(() => new Map(themes.map(theme => [theme.id, theme])), [themes]);
  const bounds = useMemo(() => getBounds([...themes.map(theme => ({ x: theme.canvasX, y: theme.canvasY })), ...nodes.map(node => ({ x: node.canvasX, y: node.canvasY }))]), [nodes, themes]);
  const themedNodes = useMemo(() => nodes.filter(node => node.themeId !== null), [nodes]);
  const balls = useMemo(() => nodes.map(node => ({ x: node.canvasX, y: node.canvasY, radius: getNodeDiameter(node) / 2 })), [nodes]);
  const visibleWidth = canvasSize.width - drawerWidth;

  const scheduleViewport = useCallback((next: CanvasViewport) => {
    pendingViewport.current = next;
    if (raf.current !== null) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = null;
      setViewport(pendingViewport.current);
    });
  }, []);

  useEffect(() => {
    if (!initiallyFitted.current && nodes.length && canvasSize.width && canvasSize.height) {
      initiallyFitted.current = true;
      scheduleViewport(initialViewport(bounds,canvasSize.width,canvasSize.height));
    }
  }, [nodes.length,bounds,canvasSize,scheduleViewport]);

  useEffect(() => {
    if ((!previewThemeId && !previewScatter) || visibleWidth <= 0 || !canvasSize.height) return;
    const points = nodes.filter(node => node.themeId === (previewScatter ? null : previewThemeId))
      .map(node => ({ x: node.canvasX, y: node.canvasY }));
    const bounds = previewScatter ? null : getBounds(points);
    const center = previewScatter ? getDensestScatterCenter(points) : bounds && {
      x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2,
    };
    if (!center) return;
    const scale = pendingViewport.current.scale;
    setGuidedPan(true);
    scheduleViewport({ scale, panX: visibleWidth / 2 - center.x * scale, panY: canvasSize.height / 2 - center.y * scale });
  }, [previewThemeId, previewScatter, nodes, visibleWidth, canvasSize.height, scheduleViewport]);

  useEffect(() => {
    setPreviewCueThemeId(null);
    if (!previewThemeId || !previewCycle) return;
    // The cue begins only once the guided pan has brought the theme into view.
    const revealTimer = window.setTimeout(() => setPreviewCueThemeId(previewThemeId), 240);
    const hideTimer = window.setTimeout(() => setPreviewCueThemeId(current => current === previewThemeId ? null : current), 3240);
    return () => {
      window.clearTimeout(revealTimer);
      window.clearTimeout(hideTimer);
    };
  }, [previewThemeId, previewCycle]);

  useEffect(() => () => { if (raf.current !== null) cancelAnimationFrame(raf.current); }, []);

  useEffect(() => {
    const element = viewportElement.current;
    if (!element) return;
    const updateSize = () => setCanvasSize({ width: element.clientWidth, height: element.clientHeight });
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
      setGuidedPan(false);
      const rect = element.getBoundingClientRect();
      scheduleViewport(zoomAt(pendingViewport.current, event.clientX - rect.left, event.clientY - rect.top, pendingViewport.current.scale + (event.deltaY > 0 ? -0.1 : 0.1)));
    };
    element.addEventListener('wheel', handleWheel, { passive: false });
    return () => element.removeEventListener('wheel', handleWheel);
  }, [scheduleViewport]);

  const returnToNodes = useCallback(() => {
    const candidates = themedNodes.length > 0 ? themedNodes : nodes;
    if (!candidates.length || visibleWidth <= 0 || canvasSize.height <= 0) return;
    const { scale, panX, panY } = pendingViewport.current;
    const centerX = visibleWidth / 2, centerY = canvasSize.height / 2;
    const currentX = (centerX - panX) / scale, currentY = (centerY - panY) / scale;
    const distance = (node: MindNode) => (node.canvasX - currentX) ** 2 + (node.canvasY - currentY) ** 2;
    const nearest = candidates.reduce((best, node) => distance(node) < distance(best) ? node : best);
    scheduleViewport({ scale, panX: centerX - nearest.canvasX * scale, panY: centerY - nearest.canvasY * scale });
  }, [scheduleViewport, nodes, themedNodes, visibleWidth, canvasSize.height]);

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    if (event.target !== event.currentTarget && event.target !== transformElement.current) return;
    setGuidedPan(false);
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStart.current = { x: event.clientX, y: event.clientY };
    dragOrigin.current = pendingViewport.current;
    isDragging.current = false;
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const start = dragStart.current;
    if (!start) return;
    const current = { x: event.clientX, y: event.clientY };
    if (!isDragging.current && !hasDragged(start, current)) return;
    isDragging.current = true;
    event.preventDefault();
    scheduleViewport({ ...dragOrigin.current, panX: dragOrigin.current.panX + current.x - start.x, panY: dragOrigin.current.panY + current.y - start.y });
  }

  function onPointerUp(event: React.PointerEvent<HTMLDivElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    dragStart.current = null;
    isDragging.current = false;
  }

  const shouldOfferReturn = ready && balls.length > 0 && visibleWidth > 0 && canvasSize.height > 0
    && !hasVisibleBall(balls, viewport, visibleWidth, canvasSize.height);

  return (
    <section className="canvas-shell" aria-label="灵感画布">
      <div className="desktop-canvas" ref={viewportElement} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
        <div className={`canvas-transform${guidedPan ? ' canvas-transform--guided' : ''}`} ref={transformElement} style={{ transform: `translate(${viewport.panX}px, ${viewport.panY}px) scale(${viewport.scale})` }}>
          {themes.map(theme => <div className="theme-anchor" key={theme.id} style={{ left: theme.canvasX, top: theme.canvasY }}><span>{theme.title}</span></div>)}
          {nodes.map(node => {
            const theme = node.themeId ? themeById.get(node.themeId) ?? null : null;
            const isScatter = theme === null;
            const diameter = getNodeDiameter(node);
            return <button className={`canvas-node${isScatter ? ' canvas-node--scatter' : ''}${activeNodeId === node.id ? ' canvas-node--active' : ''}`} key={node.id} type="button" tabIndex={-1} data-theme-id={node.themeId ?? undefined} aria-label={isScatter ? `散点：${node.label}` : node.label} style={{ left: node.canvasX - diameter / 2, top: node.canvasY - diameter / 2, width: diameter, height: diameter }} onPointerEnter={event => { if (event.pointerType === 'mouse' && !isDragging.current) onNodeHover(node); }} onPointerLeave={onNodeLeave}>
              <NodeMaterial alt="" asset={getNodeAsset(node.id, theme?.colorKey ?? null)} size={diameter} />
            </button>;
          })}
        </div>
        <div className={`node-text-layer${guidedPan ? ' node-text-layer--guided' : ''}`} aria-hidden="true" style={{ transform: `translate(${viewport.panX}px, ${viewport.panY}px)` }}>
          {themes.map(theme => previewCueThemeId === theme.id && <i className="theme-preview-cue" key={`preview-cue-${theme.id}`} style={{ left: theme.canvasX * viewport.scale, top: theme.canvasY * viewport.scale + viewport.scale * 6 + 6 }} />)}
          {nodes.map(node => {
            const diameter = getNodeDiameter(node);
            const level = getNodeContentLevel(viewport.scale, diameter);
            if (level === 'material') return null;
            const asset = getNodeAsset(node.id, node.themeId ? themeById.get(node.themeId)?.colorKey ?? null : null);
            return <div className={`node-text-overlay${usesLightNodeText(asset) ? ' node-text-overlay--light' : ''}`} key={node.id} style={{ left: (node.canvasX - diameter / 2) * viewport.scale, top: (node.canvasY - diameter / 2) * viewport.scale, width: diameter * viewport.scale, height: diameter * viewport.scale, '--node-size': `${diameter * viewport.scale}px` } as React.CSSProperties}><NodeContent node={node} level={level} isScatter={node.themeId === null} /></div>;
          })}
        </div>
        {ready && nodes.length === 0 && <p className="canvas-empty">还没有可展示的核心观点。</p>}
        {shouldOfferReturn && <button className="return-to-themes" type="button" onClick={returnToNodes} style={drawerWidth > 0 ? { left: visibleWidth / 2 } : undefined}>
          <span aria-hidden="true">←</span> {themedNodes.length > 0 ? '回到主题球位置' : '回到散点位置'}
        </button>}
      </div>
      <nav className="canvas-controls" aria-label="画布缩放控制">
        <div className="canvas-zoom-group">
          <CornerRefraction gradientId="zoom-control-refraction" />
          <button type="button" aria-label="缩小" onClick={() => scheduleViewport(zoomAt(pendingViewport.current, canvasSize.width / 2, canvasSize.height / 2, pendingViewport.current.scale - 0.1))}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14" /></svg></button>
          <output aria-label="当前缩放比例">{Math.round(viewport.scale * 100)}%</output>
          <button type="button" aria-label="放大" onClick={() => scheduleViewport(zoomAt(pendingViewport.current, canvasSize.width / 2, canvasSize.height / 2, pendingViewport.current.scale + 0.1))}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg></button>
        </div>
      </nav>
      <nav className="bottom-tools" aria-label="记录入口">
        <ToolButton label="录音展示" onClick={onOpenRecording} icon={<><rect x="8" y="3" width="8" height="12" rx="4" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7" /></>} />
        <ToolButton label="文字输入展示" onClick={onOpenTyping} icon={<><path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" /></>} />
        <ToolButton label="打开记录库" onClick={onOpenRecords} icon={<><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M9 3v18M12 8h4M12 12h4" /></>} />
      </nav>
    </section>
  );
}

function CornerRefraction({ gradientId }: { gradientId: string }) {
  return <svg className="control-corner-refraction" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id={gradientId} x1="70" y1="100" x2="100" y2="70" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#81daf3" stopOpacity=".48" /><stop offset=".48" stopColor="#bcb8fa" stopOpacity=".4" /><stop offset="1" stopColor="#f2a8d7" stopOpacity=".5" /></linearGradient></defs><path d="M70 99C87 99 99 87 99 70" fill="none" stroke={`url(#${gradientId})`} strokeWidth="1.45" strokeLinecap="round" /></svg>;
}

function ToolButton({ label, onClick, icon }: { label: string; onClick: () => void; icon: React.ReactNode }) {
  return <button className="tool-button glass-tool" type="button" aria-label={label} title={label} onClick={onClick}><span className="record-rim" aria-hidden="true" /><span className="record-inner-rim" aria-hidden="true" /><span className="record-glass" aria-hidden="true" /><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icon}</svg></button>;
}
