import { withDeadline } from './deadline';

export interface AudioCapture {
  stream: MediaStream; track: MediaStreamTrack; mimeType: string; startedAt: number;
  level: () => number; stop: () => Promise<void>; stopInput: () => void;
}

export async function captureAudio(callbacks: {
  chunk: (blob: Blob) => Promise<void>; failure: () => void; cancelled: () => boolean;
  recognitionFailure?: () => void;
}): Promise<AudioCapture> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  if (callbacks.cancelled()) { stream.getTracks().forEach(track => track.stop()); throw new Error('CANCELLED'); }
  let context: AudioContext | undefined;
  let recorder: MediaRecorder | undefined;
  try {
    context = new AudioContext({ sampleRate: 16000 });
    const source = context.createMediaStreamSource(stream);
    const destination = context.createMediaStreamDestination();
    destination.channelCount = 1; destination.channelCountMode = 'explicit';
    source.connect(destination);
    const analyser = context.createAnalyser(); analyser.fftSize = 256; source.connect(analyser);
    await withDeadline(context.resume(), 3000, 'AUDIO_CONTEXT_UNAVAILABLE');
    if (callbacks.cancelled()) throw new Error('CANCELLED');
    const track = destination.stream.getAudioTracks()[0];
    const mimeType = ['audio/webm;codecs=opus', 'audio/mp4'].find(type => MediaRecorder.isTypeSupported(type));
    recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    let writes = Promise.resolve(), stopPromise: Promise<void> | undefined;
    const recording = recorder;
    let stopping = false, recoveringContext = false;
    context.onstatechange = () => {
      if (stopping || callbacks.cancelled() || context?.state === 'running' || recoveringContext) return;
      recoveringContext = true;
      void withDeadline(context!.resume(), 3000, 'AUDIO_CONTEXT_UNAVAILABLE')
        .then(() => { if (context?.state !== 'running' && !stopping) callbacks.recognitionFailure?.(); })
        .catch(() => { if (!stopping) callbacks.recognitionFailure?.(); })
        .finally(() => { recoveringContext = false; });
    };
    recording.ondataavailable = event => {
      if (!event.data.size) return;
      writes = writes.then(() => callbacks.chunk(event.data));
      void writes.catch(callbacks.failure);
    };
    recording.onerror = callbacks.failure;
    stream.getAudioTracks().forEach(input => { input.onended = callbacks.failure; });
    let finish!: () => void;
    const ended = new Promise<void>(resolve => { finish = resolve; });
    recording.onstop = () => { finish(); if (!stopping && !callbacks.cancelled()) callbacks.failure(); };
    recording.start(1000);
    const startedAt = performance.now();
    const samples = new Uint8Array(analyser.fftSize);
    function stopInput() { stopping = true; source.disconnect(); destination.stream.getTracks().forEach(input => input.stop()); }
    return { stream, track, mimeType: recording.mimeType, startedAt,
      level() {
        analyser.getByteTimeDomainData(samples);
        return Math.sqrt(samples.reduce((sum, value) => sum + ((value - 128) / 128) ** 2, 0) / samples.length);
      }, stopInput,
      stop() {
        stopping = true;
        stopPromise ??= (async () => {
          try {
            if (recording.state !== 'inactive') recording.stop();
            await withDeadline(ended, 8000, 'CAPTURE_STOP_TIMEOUT');
            await withDeadline(writes, 10000, 'STORAGE_TIMEOUT');
          } finally {
            stopInput(); stream.getTracks().forEach(input => input.stop());
            if (context) context.onstatechange = null;
            if (context?.state !== 'closed') await withDeadline(context!.close(), 3000, 'AUDIO_CONTEXT_CLOSE_TIMEOUT');
          }
        })();
        return stopPromise;
      },
    };
  } catch (error) {
    if (recorder?.state === 'recording') recorder.stop();
    stream.getTracks().forEach(track => track.stop());
    await context?.close();
    throw error;
  }
}
