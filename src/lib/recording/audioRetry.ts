import { recognitionConstructor } from './browserRecognition';
import type { RecordingSegment } from '@/shared/recording';

export async function retryAudio(blob: Blob, signal: AbortSignal, onProgress: (seconds: number, duration: number) => void,
  checkpoints?: { windows: NonNullable<RecordingSegment['retryWindows']>; save: (window: NonNullable<RecordingSegment['retryWindows']>[number]) => Promise<void> }): Promise<string> {
  const Constructor = recognitionConstructor();
  if (!Constructor) throw new Error('RECOGNITION_UNAVAILABLE');
  const context = new AudioContext({ sampleRate: 16000 });
  const results: string[] = [];
  try {
    await context.resume();
    const buffer = await context.decodeAudioData(await blob.arrayBuffer());
    for (let offset = 0; offset < buffer.duration; offset += 20) {
      signal.throwIfAborted();
      const duration = Math.min(20, buffer.duration - offset);
      const cached = checkpoints?.windows.find(window => window.offset === offset && Math.abs(window.duration - duration) < .001);
      if (cached) { results.push(cached.text); onProgress(offset + duration, buffer.duration); continue; }
      const text = await new Promise<string>((resolve, reject) => {
        const source = context.createBufferSource(); source.buffer = buffer;
        const destination = context.createMediaStreamDestination();
        destination.channelCount = 1; destination.channelCountMode = 'explicit'; source.connect(destination);
        const track = destination.stream.getAudioTracks()[0];
        const recognition = new Constructor();
        const final = new Map<number, string>();
        let mediaEnded = false, settled = false;
        const finish = (error?: Error) => {
          if (settled) return; settled = true;
          clearTimeout(timer); signal.removeEventListener('abort', abort);
          source.onended = null;
          try { source.stop(); } catch { /* Source may not have started. */ }
          source.disconnect(); track.stop(); destination.disconnect();
          recognition.onresult = recognition.onend = recognition.onerror = recognition.onstart = null;
          recognition.abort();
          if (error) reject(error); else resolve([...final].sort(([a], [b]) => a - b).map(([, value]) => value).join(''));
        };
        const abort = () => finish(new DOMException('Cancelled', 'AbortError'));
        const timer = setTimeout(() => finish(new Error('AUDIO_RETRY_INCOMPLETE')), duration * 1000 + 20000);
        signal.addEventListener('abort', abort, { once: true });
        recognition.lang = 'zh-CN'; recognition.continuous = true; recognition.interimResults = false;
        recognition.onresult = event => {
          for (let index = 0; index < event.results.length; index++) if (event.results[index].isFinal) final.set(index, event.results[index][0]?.transcript ?? '');
        };
        recognition.onstart = () => { if (signal.aborted) abort(); else source.start(0, offset, duration); };
        recognition.onerror = () => finish(new Error('AUDIO_RETRY_INCOMPLETE'));
        recognition.onend = () => finish(mediaEnded ? undefined : new Error('AUDIO_RETRY_INCOMPLETE'));
        source.onended = () => { mediaEnded = true; recognition.stop(); };
        try { recognition.start(track); } catch { finish(new Error('AUDIO_RETRY_INCOMPLETE')); }
      });
      signal.throwIfAborted();
      await checkpoints?.save({ offset, duration, text });
      results.push(text); onProgress(offset + duration, buffer.duration);
    }
    return results.join('');
  } finally { await context.close(); }
}
