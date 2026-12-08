export interface AudioCapture {
  stream: MediaStream; track: MediaStreamTrack; mimeType: string; startedAt: number;
  level: () => number; stop: () => Promise<void>; stopInput: () => void;
}

export async function captureAudio(callbacks: {
  chunk: (blob: Blob) => Promise<void>; failure: () => void; cancelled: () => boolean;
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
    await context.resume();
    if (callbacks.cancelled()) throw new Error('CANCELLED');
    const track = destination.stream.getAudioTracks()[0];
    const mimeType = ['audio/webm;codecs=opus', 'audio/mp4'].find(type => MediaRecorder.isTypeSupported(type));
    recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    let writes = Promise.resolve(), stopPromise: Promise<void> | undefined;
    const recording = recorder;
    recording.ondataavailable = event => {
      if (!event.data.size) return;
      writes = writes.then(() => callbacks.chunk(event.data));
      void writes.catch(callbacks.failure);
    };
    recording.onerror = callbacks.failure;
    stream.getAudioTracks().forEach(input => { input.onended = callbacks.failure; });
    let finish!: () => void;
    const ended = new Promise<void>(resolve => { finish = resolve; });
    recording.onstop = finish;
    recording.start(1000);
    const startedAt = performance.now();
    const samples = new Uint8Array(analyser.fftSize);
    function stopInput() { source.disconnect(); destination.stream.getTracks().forEach(input => input.stop()); }
    return { stream, track, mimeType: recording.mimeType, startedAt,
      level() {
        analyser.getByteTimeDomainData(samples);
        return Math.sqrt(samples.reduce((sum, value) => sum + ((value - 128) / 128) ** 2, 0) / samples.length);
      }, stopInput,
      stop() {
        stopPromise ??= (async () => {
          try {
            if (recording.state !== 'inactive') recording.stop();
            await ended; await writes;
          } finally {
            stopInput(); stream.getTracks().forEach(input => input.stop());
            if (context?.state !== 'closed') await context?.close();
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
