import { replayWindows, restartBudget, resultAccumulator, createSharedRecognitionInput } from './policy.mjs';
const $ = id => document.getElementById(id);
const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
const PROBE_VERSION = 'g0-shared-5';
const pageStarted = performance.now();
let runSequence = 0;
const abortReasons = new WeakMap();
const events = [];
let segments = [], transcript = '', active = null, recognition = null, context = null;
let busy = false, retrying = false, generation = 0, totalMs = 0, lastRetry = null;
let finishPromise = null;
let liveRestartTimer = null;
const status = message => { $('status').textContent = message; };
function log(code, details = {}) {
  events.push({ at: new Date().toISOString(), pageElapsedMs: Math.round(performance.now() - pageStarted), code, ...details });
  $('events').textContent = events.map(event => JSON.stringify(event)).join('\n');
}
function controls() {
  $('start').disabled = busy || !!active || retrying || totalMs >= 600000 || !Recognition;
  $('pause').disabled = busy || !active;
  $('finish').disabled = busy || !active;
  $('retry').disabled = busy || !!active || retrying || !segments.length || !Recognition;
  $('clear').disabled = busy || !!active || retrying;
  $('cancel').disabled = !busy && !retrying;
  $('retry-format').disabled = busy || !!active || retrying;
  $('retry-window').disabled = busy || !!active || retrying;
  $('result-mode').disabled = busy || !!active || retrying;
  $('live-input').disabled = busy || !!active || retrying;
  $('verified').disabled = busy || !!active || retrying || !lastRetry?.transportComplete;
}
function showTime() {
  const ms = totalMs + (active ? performance.now() - active.started : 0);
  $('duration').textContent = `有效采集 ${(ms / 1000).toFixed(1)} 秒；缓存 ${segments.length} 段；麦克风轨道 ${active?.stream.getAudioTracks().filter(t => t.readyState === 'live').length ?? 0}`;
}
const dbPromise = new Promise((resolve, reject) => {
  const request = indexedDB.open('aha-recording-g0-probe', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('probe');
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(new Error('G0_STORAGE_OPEN_FAILED'));
  request.onblocked = () => reject(new Error('G0_STORAGE_BLOCKED'));
});
async function storage(mode, action) {
  const db = await dbPromise;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('probe', mode);
    const request = action(tx.objectStore('probe'));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(new Error('G0_STORAGE_TRANSACTION_FAILED'));
  });
}
function checkpoint() {
  return storage('readwrite', store => store.put({ segments, transcript, totalMs, savedAt: Date.now() }, 'session'));
}
function trackDetails(track) {
  // Do not expose deviceId, groupId, label, or other hardware identifiers.
  const settings = track.getSettings();
  return { kind: track.kind, readyState: track.readyState, enabled: track.enabled, muted: track.muted,
    sampleRate: settings.sampleRate ?? null, channelCount: settings.channelCount ?? null };
}
function makeRecognition(onText, onEnd, diagnostic = {}) {
  const instance = new Recognition();
  instance.lang = 'zh-CN'; instance.continuous = true; instance.interimResults = !diagnostic.finalOnly;
  const runId = ++runSequence, createdAt = performance.now();
  let resultEvents = 0, characters = 0, finalResults = 0;
  const describe = () => ({ ...diagnostic, runId, elapsedMs: Math.round(performance.now() - createdAt),
    resultEvents, characters, finalResults, staleGeneration: diagnostic.generation !== generation });
  log('RECOGNITION_CREATED', { ...describe(), lang: instance.lang,
    constructor: window.SpeechRecognition === Recognition ? 'SpeechRecognition' : 'webkitSpeechRecognition',
    interimResults: instance.interimResults,
    processLocally: typeof instance.processLocally === 'boolean' ? instance.processLocally : null });
  // Event listeners observe lifecycle without replacing the existing control callbacks.
  for (const name of ['start', 'audiostart', 'soundstart', 'speechstart', 'speechend', 'soundend', 'audioend', 'end', 'nomatch']) {
    instance.addEventListener(name, () => log(`RECOGNITION_${name.toUpperCase()}`, describe()));
  }
  instance.addEventListener('error', event => {
    const cancelled = diagnostic.generation !== generation;
    log('RECOGNITION_DIAGNOSTIC_ERROR', { ...describe(), error: event.error,
      expectedCancellation: event.error === 'aborted' && (cancelled || abortReasons.has(instance)),
      abortReason: abortReasons.get(instance) ?? null, navigatorOnline: navigator.onLine });
  });
  const results = resultAccumulator();
  instance.onresult = event => {
    const snapshot = results.update(event.results, !!diagnostic.finalOnly);
    resultEvents++;
    characters = snapshot.text.length;
    finalResults = snapshot.finalCount;
    log('RECOGNITION_RESULT', { ...describe(), resultIndex: event.resultIndex, resultsLength: event.results.length,
      finalCharacters: snapshot.finalText.length,
      slots: Array.from(event.results, (result, index) => ({ index, final: result.isFinal, characters: result[0]?.transcript?.length ?? 0 })) });
    onText(snapshot.text, snapshot);
  };
  instance.onerror = event => log('RECOGNITION_ERROR', { error: event.error });
  instance.onend = onEnd;
  return instance;
}
async function stopRecognition() {
  const instance = recognition;
  if (!instance) return;
  await new Promise(resolve => {
    const previous = instance.onend;
    const timer = setTimeout(() => {
      instance.onresult = null; instance.onend = null;
      abortReasons.set(instance, 'tail_timeout_cleanup'); instance.abort();
      log('RECOGNITION_TAIL_TIMEOUT'); resolve();
    }, 5000);
    instance.onend = () => { clearTimeout(timer); previous?.(); resolve(); };
    try { instance.stop(); } catch { clearTimeout(timer); resolve(); }
  });
  if (recognition === instance) recognition = null;
}
async function start() {
  if (busy || active || retrying || totalMs >= 600000) return;
  busy = true; const token = ++generation; controls(); status('正在申请麦克风权限…');
  let stream;
  const liveInput = $('live-input').value;
  let sharedInput = null;
  try {
    log('MICROPHONE_PERMISSION_REQUESTED', { generation: token });
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (token !== generation) { stream.getTracks().forEach(t => t.stop()); return; }
    log('MICROPHONE_GRANTED', { generation: token, tracks: stream.getAudioTracks().map(trackDetails) });
    const mimeType = ['audio/webm;codecs=opus', 'audio/mp4'].find(type => MediaRecorder.isTypeSupported(type));
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    const segment = { id: crypto.randomUUID(), chunks: [], mimeType: recorder.mimeType, finalized: false, durationMs: 0 };
    segment.liveInput = liveInput;
    segments.push(segment);
    const budget = restartBudget();
    const finalOnly = $('result-mode').value === 'final-only';
    function liveRun() {
      if (token !== generation || active?.segment !== segment) return;
      const base = transcript;
      // Each recognition run owns a clone; its cleanup cannot end the shared branch.
      const inputTrack = sharedInput?.track.clone() ?? null;
      let progress = false, terminalError = false;
      const instance = makeRecognition((text, snapshot) => {
        if (token !== generation || recognition !== instance) return;
        progress ||= !!snapshot.finalText.trim();
        transcript = base + text; $('live').value = transcript;
      }, () => {
        inputTrack?.stop();
        if (recognition === instance) recognition = null;
        log('LIVE_RECOGNITION_END', { generation: token });
        if (token !== generation || active?.segment !== segment) return;
        const delay = terminalError ? null : budget.next(progress);
        if (delay === null) {
          status('实时识别已中断，录音仍在采集；可暂停后继续或完成并重试缓存');
          log('LIVE_RESTART_EXHAUSTED', { generation: token }); return;
        }
        log('LIVE_RESTART_SCHEDULED', { generation: token, delay });
        status('识别已结束，正在受控重启；录音仍在采集');
        liveRestartTimer = setTimeout(() => { liveRestartTimer = null; liveRun(); }, delay);
      }, { phase: 'live', segment: segments.length, generation: token, finalOnly, liveInput });
      recognition = instance;
      instance.addEventListener('audiostart', () => {
        if (token !== generation || recognition !== instance || active?.segment !== segment) return;
        log('LIVE_INPUT_OPENED', { generation: token, liveInput,
          ...(inputTrack ? trackDetails(inputTrack) : {}) });
        status('识别音频输入已开启，正在录音；请核对继续后的首句');
      });
      instance.addEventListener('error', event => {
        if (['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'].includes(event.error)) terminalError = true;
      });
      try {
        log('LIVE_START_CALLED', { generation: token, input: liveInput,
          ...(inputTrack ? trackDetails(inputTrack) : {}) });
        if (inputTrack) instance.start(inputTrack); else instance.start();
        log('LIVE_START_RETURNED', { generation: token, liveInput });
        status('录音已开始，识别器正在连接；启动期间内容可能需要缓存重试');
      } catch (error) {
        inputTrack?.stop();
        recognition = null;
        log('LIVE_RECOGNITION_START_FAILED', { error: error.name });
        status('实时识别启动失败，录音仍在采集；请暂停后继续');
      }
    }
    let writes = Promise.resolve();
    let rejectStop;
    const stopped = new Promise((resolve, reject) => {
      rejectStop = reject;
      recorder.onstop = async () => {
        try { await writes; segment.finalized = true; await checkpoint(); resolve(); }
        catch (error) { reject(error); }
      };
    });
    // A rejected stop is consumed here as well as by finish(), avoiding unhandled rejection.
    void stopped.catch(() => {});
    recorder.ondataavailable = event => {
      if (event.data.size) segment.chunks.push(event.data);
      writes = writes.then(checkpoint);
      void writes.catch(() => {
        log('CHECKPOINT_FAILED'); status('缓存写入失败；请保持页面打开');
        if (active) void finish();
      });
    };
    recorder.onerror = () => { log('RECORDER_ERROR'); rejectStop(new Error('G0_RECORDER_ERROR')); void finish(); };
    recorder.start(1000);
    active = { recorder, stream, segment, started: performance.now(), stopped, sharedInput: null };
    stream.getAudioTracks().forEach(track => { track.onended = () => { log('MICROPHONE_TRACK_ENDED'); void finish(); }; });
    log('CAPTURE_STARTED', { mimeType: recorder.mimeType, liveInput, tracks: stream.getAudioTracks().map(trackDetails) });
    status('录音已开始，正在准备识别音源…');
    if (liveInput === 'shared-16000-mono') {
      try {
        sharedInput = await createSharedRecognitionInput(stream, AudioContext);
        if (token !== generation || active?.segment !== segment) {
          await sharedInput.dispose(); await finish(); return;
        }
        active.sharedInput = sharedInput;
        const actual = trackDetails(sharedInput.track);
        log('LIVE_SHARED_INPUT_READY', { generation: token, contextState: sharedInput.context.state,
          contextSampleRate: sharedInput.context.sampleRate, ...actual,
          trackFormatVerified: actual.sampleRate === 16000 && actual.channelCount === 1,
          rawTracks: stream.getAudioTracks().map(trackDetails) });
        sharedInput.context.addEventListener('statechange', event => {
          log('LIVE_CONTEXT_STATE', { generation: token, state: event.target.state });
        });
      } catch (error) {
        log('LIVE_SHARED_INPUT_FAILED', { generation: token, error: error.name });
        status('共享识别音源准备失败，录音仍在缓存；请暂停或完成后导出日志');
        return;
      }
    }
    liveRun();
  } catch (error) {
    stream?.getTracks().forEach(t => t.stop());
    log('CAPTURE_START_FAILED', { error: error.name }); status('启动失败，请查看权限、设备和事件记录');
  } finally { busy = false; controls(); }
}
function finish() {
  clearTimeout(liveRestartTimer); liveRestartTimer = null;
  if (finishPromise) return finishPromise;
  if (!active) return Promise.resolve();
  finishPromise = (async () => {
    busy = true; controls(); status('正在保存最后一段并等待识别尾句…');
    const current = active; active = null;
    current.segment.durationMs = performance.now() - current.started;
    totalMs += current.segment.durationMs;
    try {
      if (current.recorder.state !== 'inactive') current.recorder.stop();
      const recognitionStopped = stopRecognition();
      current.sharedInput?.stopInput();
      await Promise.all([current.stopped, recognitionStopped]);
      await checkpoint(); log('SEGMENT_FINALIZED', { count: segments.length, totalMs });
      status('已停止麦克风并保存。保持安静，可尝试缓存识别');
    } catch { log('FINALIZE_FAILED'); status('收尾或保存失败，不能保证刷新恢复；请保持页面打开'); }
    finally {
      current.stream.getTracks().forEach(t => t.stop());
      log('MICROPHONE_RELEASED', { tracks: current.stream.getAudioTracks().map(trackDetails) });
      try {
        await current.sharedInput?.dispose();
        if (current.sharedInput) log('LIVE_SHARED_INPUT_RELEASED');
      } catch { log('LIVE_SHARED_INPUT_CLEANUP_FAILED'); }
      busy = false; finishPromise = null; controls(); showTime();
    }
  })();
  return finishPromise;
}
async function retry() {
  if (busy || active || retrying || !segments.length) return;
  const format = $('retry-format').value;
  const requestedSampleRate = format === '16000-mono' ? 16000 : 48000;
  const requestedChannels = format === '16000-mono' ? 1 : 2;
  const windowSeconds = Number($('retry-window').value);
  const finalOnly = $('result-mode').value === 'final-only';
  retrying = true; const token = ++generation; controls(); $('verified').checked = false;
  $('candidate').value = ''; lastRetry = { complete: false, transportComplete: false, processed: 0, total: segments.length,
    format, windowSeconds, finalOnly, windowsProcessed: 0, emptyWindows: 0, actualFormats: [],
    requestedSampleRate, requestedChannels };
  const started = performance.now();
  log('RETRY_STARTED', { generation: token, segments: segments.length, navigatorOnline: navigator.onLine,
    format, requestedSampleRate, requestedChannels, windowSeconds, finalOnly });
  try {
    context = new AudioContext({ sampleRate: requestedSampleRate }); await context.resume();
    log('RETRY_CONTEXT_READY', { generation: token, state: context.state, sampleRate: context.sampleRate, format });
    context.addEventListener('statechange', event => log('RETRY_CONTEXT_STATE', { generation: token, state: event.target.state }));
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      if (token !== generation) return;
      if (!segment.finalized) throw new Error('UNFINALIZED_SEGMENT');
      const blob = new Blob(segment.chunks, { type: segment.mimeType });
      log('RETRY_DECODE_STARTED', { generation: token, segment: i + 1, bytes: blob.size,
        chunks: segment.chunks.length, mimeType: segment.mimeType });
      const buffer = await context.decodeAudioData(await blob.arrayBuffer());
      log('RETRY_DECODE_COMPLETED', { generation: token, segment: i + 1, decodedSeconds: buffer.duration,
        sampleRate: buffer.sampleRate, channels: buffer.numberOfChannels });
      if (token !== generation) return;
      const windows = replayWindows(buffer.duration, windowSeconds);
      log('RETRY_WINDOWS_PLANNED', { generation: token, segment: i + 1, count: windows.length, windowSeconds });
      for (let windowIndex = 0; windowIndex < windows.length; windowIndex++) {
      if (token !== generation) return;
      const window = windows[windowIndex];
      log('RETRY_WINDOW_STARTED', { generation: token, segment: i + 1, window: windowIndex + 1, ...window });
      const source = context.createBufferSource(); source.buffer = buffer;
      const destination = context.createMediaStreamDestination();
      destination.channelCount = requestedChannels;
      destination.channelCountMode = 'explicit';
      destination.channelInterpretation = 'speakers';
      source.connect(destination); // Never connect to context.destination (speakers).
      const track = destination.stream.getAudioTracks()[0];
      const actual = trackDetails(track);
      const formatCheck = {
        generation: token, segment: i + 1, format, requestedSampleRate, requestedChannels,
        contextSampleRate: context.sampleRate, destinationChannels: destination.channelCount,
        trackSampleRate: actual.sampleRate, trackChannels: actual.channelCount,
        trackFormatVerified: actual.sampleRate === requestedSampleRate && actual.channelCount === requestedChannels,
      };
      lastRetry.actualFormats.push(formatCheck);
      log('RETRY_FORMAT_CONFIGURED', formatCheck);
      log('RETRY_TRACK_READY', { generation: token, segment: i + 1, ...trackDetails(track) });
      for (const name of ['mute', 'unmute', 'ended']) {
        track.addEventListener(name, () => log('RETRY_TRACK_EVENT', { generation: token, segment: i + 1,
          event: name, ...trackDetails(track) }));
      }
      const prefix = $('candidate').value;
      let windowText = '', windowFinal = '';
      status(`缓存识别 ${i + 1}/${segments.length} 段，窗口 ${windowIndex + 1}/${windows.length}；请核对切分边界，保持安静`);
      await new Promise((resolve, reject) => {
        let mediaEnded = false, settled = false, serviceStarted = false, sourceStarted = false;
        const instance = makeRecognition((text, snapshot) => {
          if (token === generation) {
            windowText = text; windowFinal = snapshot.finalText;
            $('candidate').value = prefix + text;
          }
        }, () => settle(mediaEnded ? null : new Error('RECOGNITION_ENDED_BEFORE_MEDIA')),
        { phase: 'retry', segment: i + 1, window: windowIndex + 1, generation: token, format, finalOnly });
        recognition = instance;
        function settle(error) {
          if (settled) return; settled = true; clearTimeout(timer);
          log('RETRY_SETTLING', { generation: token, segment: i + 1, serviceStarted, sourceStarted, mediaEnded,
            elapsedMs: Math.round(performance.now() - started), outcome: error?.message ?? 'ended',
            cancelled: token !== generation });
          source.onended = null;
          try { source.stop(); } catch { /* source may not have started */ }
          track.stop(); source.disconnect(); destination.disconnect();
          instance.onresult = null; instance.onend = null;
          abortReasons.set(instance, 'retry_cleanup'); instance.abort();
          if (recognition === instance) recognition = null;
          if (error) reject(error); else resolve();
        }
        const timer = setTimeout(() => settle(new Error('AUDIO_RETRY_TIMEOUT')), window.duration * 1000 + 20000);
        instance.onstart = () => {
          serviceStarted = true;
          if (token === generation) {
            source.start(0, window.offset, window.duration); sourceStarted = true;
            log('RETRY_SOURCE_STARTED', { generation: token, segment: i + 1, contextState: context.state,
              elapsedMs: Math.round(performance.now() - started), ...trackDetails(track) });
          } else settle(new Error('CANCELLED'));
        };
        instance.onerror = event => {
          log(event.error === 'aborted' && token !== generation ? 'AUDIO_RETRY_CANCELLED' : 'AUDIO_RETRY_SERVICE_ERROR',
            { error: event.error, generation: token, segment: i + 1, serviceStarted, sourceStarted, mediaEnded,
              elapsedMs: Math.round(performance.now() - started), contextState: context.state, ...trackDetails(track) });
          settle(new Error('AUDIO_RETRY_SERVICE_ERROR'));
        };
        source.onended = () => {
          mediaEnded = true; log('RETRY_MEDIA_ENDED', { generation: token, segment: i + 1 });
          log('RETRY_STOP_CALLED', { generation: token, segment: i + 1 }); instance.stop();
        };
        try {
          log('RETRY_START_CALLED', { generation: token, segment: i + 1, input: 'cached_audio_track', ...trackDetails(track) });
          instance.start(track);
          log('RETRY_START_RETURNED', { generation: token, segment: i + 1 });
        } catch (error) { log('RETRY_START_EXCEPTION', { error: error.name, generation: token, segment: i + 1 }); settle(new Error('AUDIO_TRACK_START_FAILED')); }
      });
      if (token !== generation) return;
      lastRetry.windowsProcessed++;
      if (!windowText.trim()) lastRetry.emptyWindows++;
      log('RETRY_WINDOW_ENDED', { generation: token, segment: i + 1, window: windowIndex + 1,
        ...window, characters: windowText.length, finalCharacters: windowFinal.length });
      }
      if (token !== generation) return;
      lastRetry.processed++;
      log('RETRY_SEGMENT_ENDED', { segment: i + 1, decodedSeconds: buffer.duration });
    }
    lastRetry.transportComplete = true;
    status(`音频窗口已处理，尚未确认全文完整；空结果窗口 ${lastRetry.emptyWindows} 个。请核对首句、尾句、切分处及静音后内容，确认后勾选人工验收`);
  } catch (error) {
    if (token === generation) { log('AUDIO_RETRY_FAILED', { error: error.message, exceptionName: error.name, format }); status('缓存重试失败；原文字和录音仍保留'); }
  } finally {
    lastRetry.elapsedMs = performance.now() - started;
    await context?.close(); context = null; retrying = false; controls();
  }
}
function cancel() {
  clearTimeout(liveRestartTimer); liveRestartTimer = null;
  generation++;
  if (recognition) abortReasons.set(recognition, 'user_cancel');
  recognition?.abort();
  if (!active) status('已取消；迟到的麦克风授权将立即释放');
  log('USER_CANCELLED');
}
$('start').onclick = () => void start();
$('pause').onclick = $('finish').onclick = () => void finish();
$('retry').onclick = () => void retry();
$('cancel').onclick = cancel;
$('verified').onchange = () => {
  if (lastRetry) lastRetry.complete = !!lastRetry.transportComplete && $('verified').checked && !!$('candidate').value.trim();
};
$('clear').onclick = async () => {
  if (!confirm('删除本工具的测试录音与识别文字？')) return;
  try {
    await storage('readwrite', store => store.delete('session'));
    segments = []; transcript = ''; totalMs = 0; lastRetry = null;
    $('live').value = $('candidate').value = ''; $('verified').checked = false;
    status('已清除本工具缓存'); log('PROBE_CACHE_CLEARED'); controls(); showTime();
  } catch { log('CACHE_CLEAR_FAILED'); status('测试缓存清理失败'); }
};
$('export').onclick = () => {
  const evidence = {
    scope: 'Windows Edge/Chrome G0 diagnostic only; not product acceptance', probeVersion: PROBE_VERSION,
    at: new Date().toISOString(), userAgent: navigator.userAgent,
    fullVersion: $('version').value, network: $('network').value, protocol: location.protocol,
    secureContext: isSecureContext, segmentCount: segments.length, totalMs,
    lastRetry, humanConfirmed: $('verified').checked && !!lastRetry?.complete,
    liveCharacters: transcript.length, candidateCharacters: $('candidate').value.length, events,
    pending: ['大陆普通直连验证', '产品同源 HTTPS', '断网恢复', '10 分钟与刷新恢复（需分别核对）'],
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(evidence, null, 2)], { type: 'application/json' }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = `recording-g0-${lastRetry?.format ?? 'no-retry'}-${lastRetry?.finalOnly ? 'final' : 'interim'}-${lastRetry?.windowSeconds ?? 0}s-${Date.now()}.json`; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
document.addEventListener('visibilitychange', () => { if (document.hidden && active) void finish(); });
window.addEventListener('pagehide', () => {
  generation++; clearTimeout(liveRestartTimer);
  active?.stream.getTracks().forEach(t => t.stop()); recognition?.abort();
  void active?.sharedInput?.dispose().catch(() => log('LIVE_SHARED_INPUT_CLEANUP_FAILED'));
  void context?.close();
});
setInterval(() => { showTime(); if (active && totalMs + performance.now() - active.started >= 600000) void finish(); }, 250);
$('capabilities').textContent = `诊断版本 ${PROBE_VERSION}；安全上下文 ${isSecureContext}；识别 ${!!Recognition}；录音 ${!!window.MediaRecorder}；IndexedDB ${!!window.indexedDB}；Web Audio ${!!window.AudioContext}。API 存在不代表缓存识别可用。`;
log('PROBE_LOADED', { probeVersion: PROBE_VERSION, userAgent: navigator.userAgent, navigatorOnline: navigator.onLine,
  secureContext: isSecureContext, protocol: location.protocol,
  recognitionConstructor: !Recognition ? 'unavailable' : window.SpeechRecognition === Recognition ? 'SpeechRecognition' : 'webkitSpeechRecognition' });
try {
  const saved = await storage('readonly', store => store.get('session'));
  if (saved && Date.now() - saved.savedAt < 86400000) {
    segments = saved.segments; transcript = saved.transcript; totalMs = saved.totalMs;
    $('live').value = transcript; status('已恢复实际落盘的测试数据；未自动开启麦克风');
  } else {
    if (saved) await storage('readwrite', store => store.delete('session'));
    status('准备就绪，仅使用固定测试样本');
  }
} catch { log('STORAGE_UNAVAILABLE'); status('本机缓存不可用，暂停测试'); busy = true; }
controls(); showTime();
