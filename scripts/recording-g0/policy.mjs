export function replayWindows(duration, windowSeconds) {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('INVALID_AUDIO_DURATION');
  if (!Number.isFinite(windowSeconds) || windowSeconds <= 0) throw new Error('INVALID_WINDOW_SIZE');
  const windows = [];
  for (let offset = 0; offset < duration; offset += windowSeconds) {
    windows.push({ offset, duration: Math.min(windowSeconds, duration - offset) });
  }
  return windows;
}

export function restartBudget() {
  let failures = 0;
  return {
    next(progress) {
      if (progress) failures = 0;
      return [500, 1500, 3000][failures++] ?? null;
    },
  };
}

// This branch never stops or mutates the original MediaRecorder input stream.
export async function createSharedRecognitionInput(stream, AudioContextClass) {
  const context = new AudioContextClass({ sampleRate: 16000 });
  let source, destination, stopped = false, closePromise;
  function stopInput() {
    if (stopped) return;
    stopped = true;
    source?.disconnect();
    destination?.disconnect();
    destination?.stream.getTracks().forEach(track => track.stop());
  }
  function dispose() {
    stopInput();
    closePromise ??= context.close();
    return closePromise;
  }
  try {
    source = context.createMediaStreamSource(stream);
    destination = context.createMediaStreamDestination();
    destination.channelCount = 1;
    destination.channelCountMode = 'explicit';
    destination.channelInterpretation = 'speakers';
    source.connect(destination); // Never connect to context.destination (speakers).
    await context.resume();
    return { context, track: destination.stream.getAudioTracks()[0], stopInput, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

// Final results survive interim-list revisions; interim snapshots are replaceable.
export function resultAccumulator() {
  const final = new Map();
  return {
    update(results, finalOnly) {
      const current = new Map(final);
      for (let index = 0; index < results.length; index++) {
        const result = results[index];
        if (result.isFinal) final.set(index, result[0]?.transcript ?? '');
        if (result.isFinal || !finalOnly) current.set(index, final.get(index) ?? result[0]?.transcript ?? '');
      }
      const join = entries => [...entries].sort(([a], [b]) => a - b).map(([, text]) => text).join('');
      return { text: join(current), finalText: join(final), finalCount: final.size };
    },
  };
}
