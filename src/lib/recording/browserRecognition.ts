export interface SpeechResult { isFinal: boolean; [index: number]: { transcript: string } }
interface SpeechEvent { results: ArrayLike<SpeechResult>; resultIndex: number }
export interface BrowserRecognition {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((event: SpeechEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  start(track?: MediaStreamTrack): void; stop(): void; abort(): void;
}
export function recognitionConstructor(): (new () => BrowserRecognition) | undefined {
  const browser = window as unknown as { SpeechRecognition?: new () => BrowserRecognition; webkitSpeechRecognition?: new () => BrowserRecognition };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

export function listenToTrack(track: MediaStreamTrack, callbacks: {
  text: (text: string) => void; interrupted: () => void; ready: () => void;
}): { stop: () => Promise<void> } {
  const Constructor = recognitionConstructor();
  if (!Constructor) throw new Error('RECOGNITION_UNAVAILABLE');
  let instance: BrowserRecognition | null = null, stopping = false, timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0, completed = '', stopPromise: Promise<void> | undefined, resolveStop: (() => void) | undefined;
  const settle = () => { resolveStop?.(); resolveStop = undefined; };
  function run() {
    if (stopping || track.readyState !== 'live') return;
    const current = new Constructor!();
    const input = track.clone();
    const results = new Map<number, string>();
    const base = completed;
    let progressed = false, terminal = false;
    instance = current;
    current.lang = 'zh-CN'; current.continuous = true; current.interimResults = false;
    current.onstart = () => { if (!stopping && instance === current) callbacks.ready(); };
    current.onresult = event => {
      if (instance !== current) return;
      for (let index = 0; index < event.results.length; index++) {
        const result = event.results[index];
        if (result.isFinal) results.set(index, result[0]?.transcript ?? '');
      }
      const text = [...results].sort(([a], [b]) => a - b).map(([, value]) => value).join('');
      progressed ||= !!text.trim();
      completed = base + text; callbacks.text(completed);
    };
    current.onerror = event => {
      if (stopping || instance !== current) return;
      terminal = ['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'].includes(event.error);
      callbacks.interrupted();
    };
    current.onend = () => {
      input.stop();
      if (instance !== current) return;
      instance = null;
      if (stopping) { settle(); return; }
      if (progressed) failures = 0;
      const delay = [500, 1500, 3000][failures++];
      if (terminal || delay === undefined) { callbacks.interrupted(); return; }
      timer = setTimeout(run, delay);
    };
    try { current.start(input); }
    catch { input.stop(); instance = null; callbacks.interrupted(); }
  }
  run();
  return { stop() {
    if (stopPromise) return stopPromise;
    stopping = true; clearTimeout(timer);
    const current = instance;
    if (!current) return Promise.resolve();
    stopPromise = new Promise(resolve => {
      const timeout = setTimeout(() => {
        if (instance === current) { current.onresult = null; instance = null; current.abort(); callbacks.interrupted(); }
        settle();
      }, 5000);
      resolveStop = () => { clearTimeout(timeout); resolve(); };
      try { current.stop(); } catch { current.abort(); settle(); }
    });
    return stopPromise;
  } };
}
