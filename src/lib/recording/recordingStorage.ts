import { RECORDING_LEASE_MS, RECORDING_SESSION_BYTES, RECORDING_TOTAL_BYTES, ownsRecording, recordingBytes,
  type RecordingLease, type RecordingSession } from '@/shared/recording';

let database: Promise<IDBDatabase> | undefined;
function open(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('aha-recordings', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      const sessions = db.createObjectStore('sessions', { keyPath: ['userId', 'recordingId'] });
      sessions.createIndex('userId', 'userId');
      db.createObjectStore('leases', { keyPath: 'userId' });
      db.createObjectStore('chunks', { keyPath: ['userId', 'recordingId', 'segmentId', 'sequence'] });
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); database = undefined; };
      resolve(request.result);
    };
    request.onerror = request.onblocked = () => { database = undefined; reject(new Error('STORAGE_FAILED')); };
  });
  return database;
}

function requestValue<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
}
async function transaction<T>(mode: IDBTransactionMode, action: (tx: IDBTransaction) => Promise<T>): Promise<T> {
  const db = await open();
  const tx = db.transaction(['sessions', 'leases', 'chunks'], mode);
  const complete = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('STORAGE_FAILED'));
  });
  // Always consume completion, including an action that rejects before awaiting it.
  void complete.catch(() => {});
  try { const result = await action(tx); await complete; return result; }
  catch (error) { try { tx.abort(); } catch { /* Already completed or aborted. */ } throw error; }
}
const key = (session: Pick<RecordingSession, 'userId' | 'recordingId'>) => [session.userId, session.recordingId];
const chunkRange = (session: Pick<RecordingSession, 'userId' | 'recordingId'>) =>
  IDBKeyRange.bound([...key(session), ''], [...key(session), '\uffff']);
function checkSchema(value: RecordingSession): RecordingSession {
  if (value.schemaVersion !== 1 || !Array.isArray(value.segments) || typeof value.editorText !== 'string' || !Number.isFinite(value.expiresAt)) throw new Error('STORAGE_FAILED');
  return value;
}

export async function listRecordings(userId: string): Promise<RecordingSession[]> {
  return transaction('readonly', async tx => (await requestValue<RecordingSession[]>(tx.objectStore('sessions').index('userId').getAll(userId))).map(checkSchema));
}

export async function acquireRecording(session: RecordingSession, ownerToken: string): Promise<void> {
  return transaction('readwrite', async tx => {
    const leases = tx.objectStore('leases');
    const lease = await requestValue<RecordingLease | undefined>(leases.get(session.userId));
    const now = Date.now();
    if (lease && lease.expiresAt > now && lease.ownerToken !== ownerToken) throw new Error('LEASE_LOST');
    if (session.expiresAt <= now && session.submission === 'unsubmitted') throw new Error('EXPIRED');
    leases.put({ userId: session.userId, recordingId: session.recordingId, ownerToken, expiresAt: now + RECORDING_LEASE_MS });
  });
}

export async function renewRecording(session: RecordingSession, ownerToken: string): Promise<void> {
  return transaction('readwrite', async tx => {
    const store = tx.objectStore('leases');
    const lease = await requestValue<RecordingLease | undefined>(store.get(session.userId));
    if (!ownsRecording(lease, session.userId, session.recordingId, ownerToken, Date.now())) throw new Error('LEASE_LOST');
    store.put({ ...lease, expiresAt: Date.now() + RECORDING_LEASE_MS });
  });
}

export async function releaseRecording(session: RecordingSession, ownerToken: string): Promise<void> {
  return transaction('readwrite', async tx => {
    const store = tx.objectStore('leases');
    const lease = await requestValue<RecordingLease | undefined>(store.get(session.userId));
    if (lease?.ownerToken === ownerToken && lease.recordingId === session.recordingId) store.delete(session.userId);
  });
}

export async function saveRecording(session: RecordingSession, ownerToken: string,
  chunk?: { segmentId: string; sequence: number; blob: Blob }): Promise<void> {
  // Capture a snapshot before opening the async transaction, never persist a mutable controller object.
  const snapshot = structuredClone(session);
  return transaction('readwrite', async tx => {
    const lease = await requestValue<RecordingLease | undefined>(tx.objectStore('leases').get(snapshot.userId));
    if (!ownsRecording(lease, snapshot.userId, snapshot.recordingId, ownerToken, Date.now())) throw new Error('LEASE_LOST');
    if (snapshot.expiresAt <= Date.now() && snapshot.submission === 'unsubmitted') throw new Error('EXPIRED');
    const sessions = tx.objectStore('sessions');
    const previous = await requestValue<RecordingSession | undefined>(sessions.get(key(snapshot)));
    if (previous && previous.revision > snapshot.revision) throw new Error('LEASE_LOST');
    if (previous?.submission === 'accepted' && snapshot.submission !== 'accepted') throw new Error('LEASE_LOST');
    if (previous?.submittedSnapshot && JSON.stringify(previous.submittedSnapshot) !== JSON.stringify(snapshot.submittedSnapshot)) throw new Error('FROZEN_SNAPSHOT_CONFLICT');
    const all = await requestValue<RecordingSession[]>(sessions.getAll());
    const total = all.filter(item => item.userId !== snapshot.userId || item.recordingId !== snapshot.recordingId).reduce((sum, item) => sum + recordingBytes(item), recordingBytes(snapshot));
    if (recordingBytes(snapshot) > RECORDING_SESSION_BYTES || total > RECORDING_TOTAL_BYTES) throw new Error('STORAGE_LIMIT');
    if (chunk) {
      const segment = snapshot.segments.find(item => item.id === chunk.segmentId);
      if (!segment || segment.chunkCount !== chunk.sequence + 1) throw new Error('STORAGE_FAILED');
      tx.objectStore('chunks').add({ ...chunk, ...snapshotKey(snapshot) });
    }
    sessions.put(snapshot);
  });
}
function snapshotKey(session: RecordingSession) { return { userId: session.userId, recordingId: session.recordingId }; }

export async function recordingAudio(session: RecordingSession, segmentId: string): Promise<Blob> {
  return transaction('readonly', async tx => {
    const segment = session.segments.find(item => item.id === segmentId);
    if (!segment?.finalized) throw new Error('DECODE_FAILED');
    const range = IDBKeyRange.bound([...key(session), segmentId, 0], [...key(session), segmentId, Number.MAX_SAFE_INTEGER]);
    const chunks = await requestValue<{ sequence: number; blob: Blob }[]>(tx.objectStore('chunks').getAll(range));
    if (chunks.length !== segment.chunkCount || chunks.some((item, index) => item.sequence !== index || !(item.blob instanceof Blob))) throw new Error('DECODE_FAILED');
    const blob = new Blob(chunks.map(item => item.blob), { type: segment.mimeType });
    if (blob.size !== segment.byteLength || !blob.size) throw new Error('DECODE_FAILED');
    return blob;
  });
}

export async function removeRecording(session: RecordingSession, ownerToken?: string, acceptedNoteId?: string): Promise<void> {
  // Accepted marking and clearing are separate transactions so a failed clear leaves a durable receipt.
  if (acceptedNoteId) await transaction('readwrite', async tx => {
    const store = tx.objectStore('sessions');
    const stored = await requestValue<RecordingSession | undefined>(store.get(key(session)));
    if (stored) store.put({ ...stored, submission: 'accepted', acceptedNoteId, revision: stored.revision + 1 });
  });
  return transaction('readwrite', async tx => {
    const leases = tx.objectStore('leases');
    const lease = await requestValue<RecordingLease | undefined>(leases.get(session.userId));
    if (!acceptedNoteId && lease?.recordingId === session.recordingId && lease.expiresAt > Date.now() && lease.ownerToken !== ownerToken) throw new Error('LEASE_LOST');
    tx.objectStore('chunks').delete(chunkRange(session));
    tx.objectStore('sessions').delete(key(session));
    if (lease?.recordingId === session.recordingId) leases.delete(session.userId);
  });
}

export async function clearAcceptedRecording(userId: string, operationId: string, noteId: string): Promise<void> {
  for (const session of await listRecordings(userId)) if (session.operationId === operationId) await removeRecording(session, undefined, noteId);
}
