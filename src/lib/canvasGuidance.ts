import type { CanvasViewport } from './canvasMath';

export type GuidanceStep = {
  kind: 'node' | 'theme' | 'scatters'; id: string; pulse: boolean;
  viewport: CanvasViewport | null; animate: boolean;
};
export type GuidanceSnapshot = { guidedPan: boolean; themeId: string | null; nodeId: string | null; pulseNodeId: string | null };
type GuidanceConnection = { pan: (viewport: CanvasViewport) => void; freeze: () => void };
const idle: GuidanceSnapshot = { guidedPan: false, themeId: null, nodeId: null, pulseNodeId: null };

/** One animation session, one snapshot; cleanup never publishes an intermediate reset. */
export function createCanvasGuidance() {
  let connection: GuidanceConnection | null = null;
  let snapshot = idle;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let moving = false;
  const listeners = new Set<() => void>();
  const publish = (next: GuidanceSnapshot) => {
    if (snapshot.guidedPan === next.guidedPan && snapshot.themeId === next.themeId
      && snapshot.nodeId === next.nodeId && snapshot.pulseNodeId === next.pulseNodeId) return;
    snapshot = next;
    listeners.forEach(listener => listener());
  };
  const cancel = () => {
    generation++;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (moving) connection?.freeze();
    moving = false;
  };
  return {
    // Bind browser effects only after React has committed the DOM.
    connect(next: GuidanceConnection) {
      if (connection) cancel();
      connection = next;
      return () => {
        if (connection !== next) return;
        cancel();
        connection = null;
      };
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getSnapshot: () => snapshot,
    getServerSnapshot: () => idle,
    cancel,
    stop() { cancel(); publish(idle); },
    start(resolve: (index: number) => GuidanceStep | null | undefined) {
      if (timer !== null || moving) cancel();
      if (!connection) { publish(idle); return; }
      const session = generation;
      const delay = (callback: () => void, ms: number) => {
        timer = setTimeout(() => { timer = null; if (session === generation) callback(); }, ms);
      };
      function station(index: number) {
        if (session !== generation) return;
        let step = resolve(index);
        while (step === null) { index++; step = resolve(index); }
        if (!step) { publish(idle); return; }
        const current = step;
        moving = current.viewport !== null && current.animate;
        publish({ ...idle, guidedPan: moving });
        if (current.viewport) connection?.pan(current.viewport);
        delay(() => {
          moving = false;
          publish({ guidedPan: snapshot.guidedPan, themeId: current.kind === 'theme' ? current.id : null,
            nodeId: current.kind === 'node' && !current.pulse ? current.id : null,
            pulseNodeId: current.kind === 'node' && current.pulse ? current.id : null });
          delay(() => station(index + 1), current.pulse ? 1200 : 3000);
        }, moving ? 240 : 0);
      }
      station(0);
    },
  };
}
