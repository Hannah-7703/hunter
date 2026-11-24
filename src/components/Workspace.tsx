'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DesktopAuth } from '@/components/DesktopAuth';
import { NoteEditor } from '@/components/NoteEditor';
import { DesktopCanvasViewport } from '@/components/DesktopCanvasViewport';
import { ThemeTitleEditor } from '@/components/ThemeTitleEditor';
import { clearAcceptedDraft, restoreDraft, restorePendingDrafts, storeDraft, type LocalDraft } from '@/lib/draftStorage';
import { loadWorkspace, shouldAdvanceOperation, workspaceRequest, WorkspaceApiError, type WorkspaceData } from '@/lib/workspaceClient';
import { MAX_INPUT_LENGTH, parseSubmitNote, type NoteOperationStatus } from '@/shared/noteOperation';
import type { WorkspaceNote } from '@/shared/workspace';
import type { MindNode } from '@/shared/domain';
import type { ThemeTitle } from '@/shared/themeTitle';

type Tab = '记录' | '主题';
type ContextPanel = { kind: 'context'; themeId: string | null; scrollTop?: number };
type Panel = { kind: 'records' } | ContextPanel | { kind: 'notes'; noteId: string; fromRecords: boolean; returnTo?: ContextPanel } | null;
type Submission = { id: string; text: string; landed: boolean; noteId?: string; invalid?: boolean; issue?: string };
const inputValidationMessage = '请补充可分析的内容，不能只输入空白、符号或语气词。';
const invalidResultTitle = '未提炼出有效内容';
const previewCloseDelayMs = 1000;
const scatterPreviewDelayMs = 300;
const externalNoteReferences = [
  /(?:这|本)[篇条](?:笔记|记录)|(?:这|本)次记录的内容/,
  /上述|前述|上文|前文|下文|后文|如(?:上|下)所述|(?:上面|前面|后面)那段|前一段|下一段/,
  /(?:前面|上面|后面|先前|之前|刚才|刚刚|开头|文中|上文|前文|后文|下文)(?:会)?(?:所述|提到|提及|说到|说过|说的|讲到|谈到|讨论过的|列出|所列)/,
];
const empty: WorkspaceData = { notes: [], themes: [], nodes: [], operations: [] };
const newDraft = (): LocalDraft => ({ operationId: crypto.randomUUID(), text: '', submitted: false });

function visibleWorkspace(data: WorkspaceData, deleted: ReadonlySet<string>): WorkspaceData {
  const nodes = data.nodes.filter(node => !deleted.has(node.noteId));
  const usedThemes = new Set(nodes.map(node => node.themeId));
  return {
    notes: data.notes.filter(note => !deleted.has(note.id)),
    nodes,
    themes: data.themes.filter(theme => usedThemes.has(theme.id)),
    operations: data.operations.filter(operation => !deleted.has(operation.noteId)),
  };
}

export default function Workspace() {
  return <DesktopAuth>{userId => <UserWorkspace key={userId} userId={userId} />}</DesktopAuth>;
}

function ScatterThemeEntry({ count, onPreview, onOpen }: { count: number; onPreview: (active: boolean) => void; onOpen: () => void }) {
  const timer = useRef<number | null>(null);
  const leave = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    onPreview(false);
  }, [onPreview]);
  useEffect(() => leave, [leave]);

  return <button type="button" className="theme-entry"
    onPointerEnter={event => {
      if (event.pointerType !== 'mouse' || event.buttons) return;
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => { timer.current = null; onPreview(true); }, scatterPreviewDelayMs);
    }} onPointerLeave={leave} onPointerCancel={leave} onClick={() => { leave(); onOpen(); }}>
    <strong>尚未归类</strong><span>{count} 个散点</span>
  </button>;
}

function UserWorkspace({ userId }: { userId: string }) {
  const [data, setData] = useState<WorkspaceData>(empty);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [completionNotices, setCompletionNotices] = useState<string[]>([]);
  const [retryIssue, setRetryIssue] = useState<{ id: string; message: string } | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [tab, setTab] = useState<Tab>('记录');
  const [previewThemeId, setPreviewThemeId] = useState<string | null>(null);
  const [previewScatter, setPreviewScatter] = useState(false);
  const showScatterPreview = useCallback((active: boolean) => {
    if (active) setPreviewThemeId(null);
    setPreviewScatter(active);
  }, []);
  const [previewCycle, setPreviewCycle] = useState(0);
  const [deleteNoteId, setDeleteNoteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const deletedNotes = useRef(new Set<string>());
  const [typing, setTyping] = useState(false);
  const typingRef = useRef(false);
  const [draft, setDraftState] = useState<LocalDraft | null>(null);
  const draftRef = useRef<LocalDraft | null>(null);
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [inputIssue, setInputIssue] = useState('');
  const [hoveredNode, setHoveredNode] = useState<MindNode | null>(null);
  const foreground = useRef<string | null>(null);
  const accepted = useRef(new Set<string>());
  const announcedNodes = useRef(new Map<string, Set<string>>());
  const announcedClusters = useRef(new Set<string>());
  const inFlight = useRef(new Set<string>());
  const epoch = useRef(0);
  const refreshing = useRef<{ epoch: number; promise: Promise<WorkspaceData | null>; themeTitles: Map<string, ThemeTitle> } | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recordsScroll = useRef(0);
  const drawer = useRef<HTMLElement>(null);
  const previewDrawer = useRef<HTMLElement>(null);
  const pointerNode = useRef<string | null>(null);
  const scrollFrame = useRef<number | null>(null);
  const motionSheet = useRef<HTMLElement>(null);
  const captureSheet = useRef<HTMLElement>(null);
  const startRect = useRef<DOMRect | null>(null);
  const [drawerWidth, setDrawerWidth] = useState(0);
  const controller = useRef<AbortController | null>(null);

  const cancelPreviewClose = useCallback(() => {
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);
  const clearHover = useCallback(() => {
    cancelPreviewClose();
    pointerNode.current = null;
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = null;
    setHoveredNode(null);
  }, [cancelPreviewClose]);
  const openPanel = useCallback((next: Panel) => { clearHover(); setRetryIssue(null); setPanel(next); }, [clearHover]);
  const updateSubmission = useCallback((id: string, changes: Partial<Submission>) => {
    setSubmission(current => current?.id === id ? { ...current, ...changes } : current);
  }, []);
  const showTyping = (value: boolean) => { typingRef.current = value; setTyping(value); };
  const updateDraft = (value: LocalDraft) => { draftRef.current = value; setDraftState(value); };
  const saveLocal = (value: LocalDraft) => { try { return storeDraft(localStorage, userId, value); } catch { return false; } };
  const checkSession = useCallback((failure: unknown) => {
    if (failure instanceof WorkspaceApiError && failure.status === 401) window.dispatchEvent(new Event('aha-session-invalid'));
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(current => current === notice ? '' : current), 3000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const refresh = useCallback((): Promise<WorkspaceData | null> => {
    const generation = epoch.current;
    if (refreshing.current?.epoch === generation) return refreshing.current.promise;
    const themeTitles = new Map<string, ThemeTitle>();
    const promise = loadWorkspace(controller.current?.signal, userId).then(loaded => {
      if (generation !== epoch.current) return null;
      if (themeTitles.size) loaded.themes = loaded.themes.map(theme => ({ ...theme, ...themeTitles.get(theme.id) }));
      const value = visibleWorkspace(loaded, deletedNotes.current);
      setData(value); setError('');
      return value;
    }).catch(failure => {
      if (generation === epoch.current && !(failure instanceof DOMException && failure.name === 'AbortError')) {
        checkSession(failure); setError('读取工作台失败，请重试');
      }
      return null;
    }).finally(() => {
      if (refreshing.current?.epoch === generation) refreshing.current = null;
      if (generation === epoch.current) setLoading(false);
    });
    refreshing.current = { epoch: generation, promise, themeTitles };
    return promise;
  }, [checkSession, userId]);

  const advance = useCallback(async (operation: NoteOperationStatus) => {
    const generation = epoch.current, key = `${generation}:advance:${operation.operationId}`;
    if (!shouldAdvanceOperation(operation) || inFlight.current.has(key)) return;
    inFlight.current.add(key);
    try {
      const step = operation.stage === 'pending' ? 'advance' : 'graph';
      const updated = await workspaceRequest<NoteOperationStatus>(`/api/operations/${operation.operationId}/${step}`, {
        method: 'POST', signal: controller.current?.signal, headers: { 'X-Workspace-User': userId },
      });
      if (generation !== epoch.current) return;
      const saved = updated.stage === 'nodes_saved' || updated.stage === 'completed';
      let latest = await refresh();
      if (saved && !latest?.nodes.some(node => node.noteId === updated.noteId) && generation === epoch.current) latest = await refresh();
      if (generation !== epoch.current) return;
      const noteNodes = latest?.nodes.filter(node => node.noteId === updated.noteId) ?? [];
      if (saved && noteNodes.length) {
        const previousThemed = announcedNodes.current.get(operation.operationId);
        const first = previousThemed === undefined;
        const classified = updated.stage === 'completed' && updated.clusterOutcome === 'grouped'
          && noteNodes.some(node => node.themeId !== null && !previousThemed?.has(node.id))
          && !announcedClusters.current.has(operation.operationId);
        if (foreground.current === operation.operationId && (first || classified)) {
          if (first) announcedNodes.current.set(operation.operationId, new Set(noteNodes.filter(node => node.themeId !== null).map(node => node.id)));
          if (classified) announcedClusters.current.add(operation.operationId);
          requestAnimationFrame(() => requestAnimationFrame(() => {
            if (generation === epoch.current && foreground.current === operation.operationId) {
              setCompletionNotices(current => [...current, first ? '笔记已整理，节点已加入脑图' : '新创建的节点已完成分类']);
            }
          }));
        }
      }
      if (foreground.current === operation.operationId) {
        updateSubmission(operation.operationId, { invalid: updated.stage === 'invalid', issue: undefined });
      }
    } catch (failure) {
      if (generation === epoch.current) {
        if (failure instanceof WorkspaceApiError && failure.status === 404) { void refresh(); return; }
        checkSession(failure);
        if (foreground.current === operation.operationId) updateSubmission(operation.operationId, { issue: '整理请求未完成，原始输入已保存。页面恢复连接后可继续处理。' });
      }
    } finally { inFlight.current.delete(key); }
  }, [refresh, checkSession, updateSubmission, userId]);

  const accept = useCallback(async (value: LocalDraft) => {
    const generation = epoch.current, key = `${generation}:accept:${value.operationId}`;
    if (inFlight.current.has(key) || accepted.current.has(value.operationId)) return;
    inFlight.current.add(key);
    try {
      const operation = await workspaceRequest<NoteOperationStatus>('/api/operations', {
        method: 'POST', body: JSON.stringify(parseSubmitNote({ operationId: value.operationId, content: value.text })),
        signal: controller.current?.signal, headers: { 'X-Workspace-User': userId },
      });
      if (generation !== epoch.current) return;
      accepted.current.add(value.operationId);
      let cleared = false;
      try { cleared = clearAcceptedDraft(localStorage, userId, value.operationId); } catch { /* Acceptance is already confirmed. */ }
      updateSubmission(value.operationId, { noteId: operation.noteId, invalid: operation.stage === 'invalid',
        issue: cleared ? undefined : '原始输入已保存，本机副本未能清理。' });
      if (draftRef.current?.operationId === value.operationId) {
        updateDraft(newDraft()); showTyping(false);
      }
      await refresh();
      if (generation === epoch.current) await advance(operation);
    } catch (failure) {
      if (generation === epoch.current) {
        if (failure instanceof WorkspaceApiError && failure.code === 'OPERATION_DELETED') {
          accepted.current.add(value.operationId);
          try { clearAcceptedDraft(localStorage, userId, value.operationId); } catch { /* Server rejects replay. */ }
          if (draftRef.current?.operationId === value.operationId) { updateDraft(newDraft()); showTyping(false); }
          if (foreground.current === value.operationId) { foreground.current = null; setSubmission(null); }
          setNotice('这篇笔记已永久删除');
          return;
        }
        checkSession(failure);
        updateSubmission(value.operationId, { issue: failure instanceof WorkspaceApiError && failure.status === 409
          ? '提交身份与已保存内容冲突，本机内容已保留。' : '暂存本机，尚未同步。恢复连接后会补存。' });
      }
    } finally { inFlight.current.delete(key); }
  }, [advance, refresh, userId, checkSession, updateSubmission]);

  useEffect(() => {
    const generation = ++epoch.current;
    controller.current = new AbortController();
    try {
      const restored = restoreDraft(localStorage, userId);
      updateDraft(restored ?? newDraft());
      if (restored && !restored.submitted && restored.text) showTyping(true);
    } catch { updateDraft(newDraft()); setNotice('本机草稿读取失败，请保留浏览器数据'); }
    const tick = async () => {
      if (document.visibilityState === 'hidden') return;
      try {
        const identity = await workspaceRequest<{ authenticated: boolean; userId: string | null }>('/api/auth/me', { signal: controller.current?.signal });
        if (generation !== epoch.current) return;
        if (!identity.authenticated || identity.userId !== userId) { window.dispatchEvent(new Event('aha-session-invalid')); return; }
      } catch (failure) { if (generation === epoch.current) { checkSession(failure); setError('连接失败，请检查网络后重试'); setLoading(false); } return; }
      const latest = await refresh();
      if (generation !== epoch.current) return;
      if (latest) for (const operation of latest.operations) void advance(operation);
      try { for (const value of restorePendingDrafts(localStorage, userId)) void accept(value); }
      catch { if (generation === epoch.current) setNotice('本机待同步记录读取失败，请保留浏览器数据'); }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 5000);
    window.addEventListener('online', tick); document.addEventListener('visibilitychange', tick);
    return () => {
      epoch.current++; controller.current?.abort(); foreground.current = null;
      window.clearInterval(timer); window.removeEventListener('online', tick); document.removeEventListener('visibilitychange', tick);
      cancelPreviewClose();
    };
  }, [userId, refresh, advance, accept, checkSession, cancelPreviewClose]);

  const moving = submission !== null && !submission.landed;
  const waiting = submission?.landed === true;
  const submittedNote = submission?.noteId ? data.notes.find(value => value.id === submission.noteId) : undefined;
  const resultNote = waiting && (submittedNote?.cleanedOriginal != null || submission.invalid || submittedNote?.title === invalidResultTitle) ? submittedNote : undefined;
  const shownPanel: Panel = panel ?? (resultNote ? { kind: 'notes', noteId: resultNote.id, fromRecords: false } : null);
  const pendingPanel = waiting && !shownPanel;
  const pendingOperation = submission ? data.operations.find(value => value.operationId === submission.id) : undefined;
  const panelKind = shownPanel?.kind;
  const openedNoteId = shownPanel?.kind === 'notes' ? shownPanel.noteId : null;
  const note = openedNoteId ? data.notes.find(value => value.id === openedNoteId) : undefined;
  const noteOperation = note ? data.operations.find(value => value.noteId === note.id) : undefined;
  const waitingOperation = pendingPanel ? pendingOperation : noteOperation?.stage === 'pending' ? noteOperation : undefined;
  const showWaitingNotes = pendingPanel || waitingOperation !== undefined;
  const completionNotice = !moving && !showWaitingNotes && !notice ? completionNotices[0] : undefined;
  useEffect(() => {
    if (!completionNotice) return;
    const timer = window.setTimeout(() => setCompletionNotices(current => current.slice(1)), 3000);
    return () => window.clearTimeout(timer);
  }, [completionNotice]);
  useLayoutEffect(() => {
    const element = drawer.current;
    if (!element) return;
    const measure = () => setDrawerWidth(element.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const id = moving ? submission?.id : undefined;
    const element = motionSheet.current, start = startRect.current;
    if (!id || !element) return;
    const finish = () => updateSubmission(id, { landed: true });
    if (!start || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { finish(); return; }
    const end = element.getBoundingClientRect();
    if (!end.width) { finish(); return; }
    const initialOffset = start.right - end.right;
    const middleOffset = start.left + start.width / 2 - (end.left + end.width / 2);
    const easing = getComputedStyle(element).getPropertyValue('--ease-in-out').trim() || 'cubic-bezier(.77,0,.175,1)';
    const animation = element.animate([
      { width: `${start.width}px`, borderTopRightRadius: '28px', transform: `translateX(${initialOffset}px)`, offset: 0, easing },
      { width: `${end.width}px`, borderTopRightRadius: '28px', transform: `translateX(${middleOffset}px)`, offset: 1 / 3, easing },
      { width: `${end.width}px`, borderTopRightRadius: '0', transform: 'translateX(0)', offset: 1 },
    ], { duration: 1200, fill: 'both' });
    animation.onfinish = finish;
    window.addEventListener('resize', finish, { once: true });
    return () => { animation.onfinish = null; animation.cancel(); window.removeEventListener('resize', finish); };
  }, [moving, submission?.id, updateSubmission]);
  useLayoutEffect(() => {
    if (!drawer.current) return;
    if (panelKind === 'records') drawer.current.scrollTop = recordsScroll.current;
    else if (panel?.kind === 'context') drawer.current.scrollTop = panel.scrollTop ?? 0;
    else drawer.current.scrollTop = 0;
  }, [panelKind, openedNoteId, panel]);
  const closePresentation = useCallback(() => {
    foreground.current = null; setSubmission(null); setCompletionNotices([]); typingRef.current = false; setTyping(false); openPanel(null);
  }, [openPanel]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !deleteDialog.current?.open) closePresentation(); };
    window.addEventListener('keydown', escape); return () => window.removeEventListener('keydown', escape);
  }, [closePresentation]);
  function startTyping() {
    closePresentation();
    setNotice(''); setInputIssue('');
    if (!draftRef.current || draftRef.current.submitted) updateDraft(newDraft());
    showTyping(true);
  }
  function hoverNode(node: MindNode) {
    if (typingRef.current || moving || showWaitingNotes || deleteNoteId) return;
    if (drawer.current?.querySelector('.theme-title-edit')) return;
    if (drawer.current?.contains(document.activeElement) && document.activeElement instanceof HTMLTextAreaElement) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && drawer.current?.contains(selection.anchorNode)) return;
    clearHover();
    pointerNode.current = node.id;
    setHoveredNode(node);
  }
  function schedulePreviewClose() {
    cancelPreviewClose();
    closeTimer.current = setTimeout(clearHover, previewCloseDelayMs);
  }
  function leaveNode() {
    if (!pointerNode.current) return;
    pointerNode.current = null;
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = null;
    const container = previewDrawer.current;
    if (container) container.scrollTo({ top: container.scrollTop, behavior: 'instant' });
    schedulePreviewClose();
  }
  const active = hoveredNode ? data.nodes.find(node => node.id === hoveredNode.id) : undefined;
  const activeNodeId = active?.id;
  useLayoutEffect(() => {
    const container = previewDrawer.current;
    if (!container || !activeNodeId || pointerNode.current !== activeNodeId) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = null;
      if (pointerNode.current !== activeNodeId) return;
      const row = container.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(activeNodeId)}"]`);
      if (!row) return;
      const containerRect = container.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      const visibleTop = containerRect.top + 20;
      const visibleBottom = containerRect.bottom - 20;
      if (rowRect.top >= visibleTop && rowRect.bottom <= visibleBottom) return;
      const top = container.scrollTop + rowRect.top - containerRect.top - (container.clientHeight - rowRect.height) / 2;
      container.scrollTo({ top: Math.max(0, top), behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    });
    return () => {
      if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
      scrollFrame.current = null;
      container.scrollTo({ top: container.scrollTop, behavior: 'instant' });
    };
  }, [activeNodeId]);
  const [retrying, setRetrying] = useState<string | null>(null);
  async function retryTask(operation: NoteOperationStatus) {
    if (retrying) return;
    setRetryIssue(null);
    setRetrying(operation.operationId);
    const generation = epoch.current;
    try {
      const updated = await workspaceRequest<NoteOperationStatus>(`/api/operations/${operation.operationId}/retry`, {
        method: 'POST', headers: { 'X-Workspace-User': userId }, body: JSON.stringify({ expectedVersion: operation.version }), signal: controller.current?.signal,
      });
      if (generation !== epoch.current) return;
      await refresh(); await advance(updated);
    } catch (failure) {
      if (generation === epoch.current) {
        checkSession(failure);
        setRetryIssue({ id: operation.operationId, message: '重试未启动，已保存内容不受影响。请稍后再试。' });
        void refresh();
      }
    } finally { if (generation === epoch.current) setRetrying(null); }
  }
  function openNote(value: WorkspaceNote) {
    recordsScroll.current = drawer.current?.scrollTop ?? 0; foreground.current = null; setSubmission(null);
    openPanel({ kind: 'notes', noteId: value.id, fromRecords: true });
  }
  function backFromNotes() {
    if (shownPanel?.kind === 'notes' && shownPanel.returnTo) openPanel(shownPanel.returnTo);
    else if (shownPanel?.kind === 'notes' && shownPanel.fromRecords) openPanel({ kind: 'records' });
    else closePresentation();
  }
  useEffect(() => {
    const dialog = deleteDialog.current;
    if (deleteNoteId && dialog && !dialog.open) dialog.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, [deleteNoteId]);
  const deleteNodeCount = data.nodes.filter(node => node.noteId === deleteNoteId).length;
  async function deleteRecord() {
    if (!deleteNoteId || deleting) return;
    const noteId = deleteNoteId;
    const generation = epoch.current;
    setDeleting(true);
    setDeleteError('');
    try {
      const result = await workspaceRequest<{ operationId: string | null }>(`/api/notes/${encodeURIComponent(noteId)}`, {
        method: 'DELETE',
        body: JSON.stringify({ expectedNodes: deleteNodeCount }),
        headers: { 'X-Workspace-User': userId },
        signal: controller.current?.signal,
      });
      if (generation !== epoch.current) return;
      if (result.operationId && foreground.current === result.operationId) { foreground.current = null; setSubmission(null); }
      try {
        localStorage.removeItem(`aha-v3:${userId}:note-edit:${noteId}`);
        if (result.operationId) clearAcceptedDraft(localStorage, userId, result.operationId);
      } catch { /* Database deletion has already succeeded. */ }
      deletedNotes.current.add(noteId);
      setData(current => visibleWorkspace(current, deletedNotes.current));
      setDeleteNoteId(null);
      setNotice('笔记已永久删除');
      void refresh();
    } catch (failure) {
      if (generation !== epoch.current) return;
      checkSession(failure);
      if (failure instanceof WorkspaceApiError && failure.code === 'DELETE_COUNT_CHANGED') {
        await refresh();
        setDeleteError('关联节点数量已变化，请核对后重新确认。');
      } else if (failure instanceof WorkspaceApiError && failure.status === 404) {
        deletedNotes.current.add(noteId);
        setData(current => visibleWorkspace(current, deletedNotes.current));
        setDeleteNoteId(null);
        setNotice('这篇笔记已不存在');
      } else setDeleteError('暂时无法删除，请稍后重试。');
    } finally {
      if (generation === epoch.current) setDeleting(false);
    }
  }
  function showContext(themeId: string | null) {
    if (shownPanel?.kind === 'records') recordsScroll.current = drawer.current?.scrollTop ?? 0;
    setPreviewThemeId(null);
    openPanel({ kind: 'context', themeId });
  }
  const saveThemeTitle = useCallback(async (id: string, title: string, expectedTitle: string) => {
    const generation = epoch.current;
    try {
      const saved = await workspaceRequest<ThemeTitle>(`/api/themes/${encodeURIComponent(id)}`, {
        method: 'PATCH', headers: { 'X-Workspace-User': userId }, signal: controller.current?.signal,
        body: JSON.stringify({ title, expectedTitle }),
      });
      if (generation !== epoch.current) return;
      // A poll started before the rename may still return the old title.
      refreshing.current?.themeTitles.set(id, saved);
      setData(current => ({ ...current, themes: current.themes.map(theme => theme.id === id ? { ...theme, ...saved } : theme) }));
    } catch (failure) {
      if (generation === epoch.current) {
        checkSession(failure);
        if (failure instanceof WorkspaceApiError && failure.status === 409) void refresh();
      }
      throw failure;
    }
  }, [userId, checkSession, refresh]);
  function contextContent(themeId: string | null, selected?: string) {
    const theme = data.themes.find(value => value.id === themeId);
    const nodes = data.nodes.filter(value => value.themeId === themeId);
    return <section className="context-drawer">
      {!selected && <button className="context-back" type="button" aria-label="返回主题列表" onClick={() => { setTab('主题'); openPanel({ kind: 'records' }); }}>‹</button>}
      {theme && !selected ? <ThemeTitleEditor key={theme.id} theme={theme} onRename={saveThemeTitle} />
        : <h1 className="context-title">{theme?.title ?? '尚未归类'}</h1>}
      <div className="context-list">{nodes.length === 0 && <p>{themeId === null ? '暂无未归类节点' : '暂无节点'}</p>}
        {nodes.map(value => <article className={`context-row note-readonly${value.id === selected ? ' context-row--active' : ''}`} data-node-id={value.id} key={value.id}>
          <strong>{value.label}</strong><p>{value.detail}</p>
          {externalNoteReferences.some(pattern => pattern.test(value.detail)) && data.notes.some(note => note.id === value.noteId) &&
            <button className="context-source" type="button" aria-label={`查看「${value.label}」的来源笔记`} onClick={() => {
              const scrollTop = (selected ? previewDrawer.current : drawer.current)?.scrollTop ?? 0;
              setPreviewThemeId(null);
              foreground.current = null; setSubmission(null);
              openPanel({ kind: 'notes', noteId: value.noteId, fromRecords: false, returnTo: { kind: 'context', themeId, scrollTop } });
            }}>
              <svg aria-hidden="true" viewBox="0 0 18 14" width="16" height="12" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2.5 2v8h13m-4-4 4 4-4 3" />
              </svg>
              <span>来源</span>
            </button>}
        </article>)}
      </div>
    </section>;
  }
  const drawerOpen = !!shownPanel || pendingPanel;
  const scatterCount = data.nodes.filter(node => node.themeId === null).length;
  return <main className="desktop-workspace">
    <DesktopCanvasViewport themes={data.themes} nodes={data.nodes} ready={!loading && !error} activeNodeId={active?.id ?? null} previewThemeId={previewThemeId} previewScatter={previewScatter} previewCycle={previewCycle} drawerWidth={drawerOpen || active ? drawerWidth : 0} onNodeHover={hoverNode} onNodeLeave={leaveNode}
      onOpenTyping={startTyping} onOpenRecording={() => setNotice('录音与转写将在文字链路完成后的下一阶段接入')}
      onOpenRecords={() => { closePresentation(); openPanel({ kind: 'records' }); }} />
    {loading && !error && <div className="glass-status-pill" role="status">正在加载工作台…</div>}
    {!loading && (error || (!data.nodes.length && !typing && !drawerOpen && !moving && !active)) && <section className="workspace-status" role="status">
      <p>{error || '画布还没有节点，写下第一篇记录吧'}</p>{error && <button className="organize" onClick={() => void refresh()}>重试读取</button>}
    </section>}
    {(notice || completionNotice) && <div className="workspace-notice" role="status"><span>{notice || completionNotice}</span></div>}
    <aside ref={drawer} className={`right-drawer${drawerOpen ? ' right-drawer--open' : ''}${panelKind === 'notes' || pendingPanel ? ' right-drawer--notes' : ''}${active ? ' right-drawer--covered' : ''}${waiting ? ' right-drawer--landed' : ''}`} aria-hidden={!drawerOpen || !!active} inert={!drawerOpen || !!active}
      onScroll={event => { if (panelKind === 'records') recordsScroll.current = event.currentTarget.scrollTop; }}>
      {drawerOpen && <button className="drawer-close" onClick={closePresentation} aria-label="关闭抽屉">×</button>}
      {shownPanel?.kind === 'context' && contextContent(shownPanel.themeId)}
      {shownPanel?.kind === 'records' && <section className="records-drawer" aria-label="记录库"><nav className="record-tabs">{(['记录', '主题'] as const).map(value => <button className={tab === value ? 'record-tabs__active' : ''} key={value} onClick={() => { recordsScroll.current = 0; if (drawer.current) drawer.current.scrollTop = 0; setTab(value); }}>{value}</button>)}</nav>
        {tab === '记录' && <>
          <div className="record-stats">{[[data.themes.length, '主题'], [data.nodes.length, '节点'], [data.notes.length, '记录']].map(([count, label]) => <div key={label}><strong>{count}</strong><span>{label}</span></div>)}</div>
          <div className="record-list">
            {!data.notes.length && <p>暂无记录</p>}
            {data.notes.map(value => <div className="record-row" key={value.id}>
              <button className="record-entry" type="button" onClick={() => openNote(value)}><strong>{value.title}</strong><span>{new Date(value.createdAt).toLocaleString('zh-CN')}</span></button>
              <button className="record-delete" type="button" aria-label={`删除笔记：${value.title}`} onClick={() => { setDeleteError(''); setDeleteNoteId(value.id); }}>×</button>
            </div>)}
          </div>
        </>}
        {tab === '主题' && <div className="theme-list">{data.themes.map(value => <button type="button" className="theme-entry" key={value.id} onPointerEnter={() => { setPreviewThemeId(value.id); setPreviewCycle(cycle => cycle + 1); }} onPointerLeave={() => setPreviewThemeId(null)} onFocus={() => { setPreviewThemeId(value.id); setPreviewCycle(cycle => cycle + 1); }} onBlur={() => setPreviewThemeId(null)} onClick={() => showContext(value.id)}><strong>{value.title}</strong><span>{value.semanticSummary}</span></button>)}
          {scatterCount > 0 && <ScatterThemeEntry count={scatterCount} onPreview={showScatterPreview} onOpen={() => showContext(null)} />}
        </div>}
      </section>}
      {showWaitingNotes && <section className="real-ai-notes" aria-label="AI Notes">
        <button className="notes-back" onClick={backFromNotes} aria-label="返回">‹</button>
        <h1 className="note-title">{submission?.issue || waitingOperation?.errorCode ? '整理暂未完成' : submission?.noteId || note ? '正在整理' : '正在保存原始输入'}</h1>
        <p className="note-save-state" role="status">{submission?.issue ?? (waitingOperation?.errorCode ? '原始输入已保存，可继续处理。' : submission?.noteId || note ? '预计约 0.5–5 分钟，可返回开始下一篇记录。' : '正在同步。页面关闭后可能暂停。')}</p>
        {waitingOperation?.errorCode && <button className="note-action" type="button" disabled={retrying !== null} onClick={() => void retryTask(waitingOperation)}>{retrying === waitingOperation.operationId ? '正在重试…' : '继续处理'}</button>}
        {retryIssue && retryIssue.id === waitingOperation?.operationId && <p className="note-task-status" role="status">{retryIssue.message}</p>}
        <details className="note-section" open><summary><h2>提炼原文</h2></summary><p className="note-glass-card note-original">整理文本尚未生成</p></details>
        <details className="note-section" open><summary><h2>看见自己</h2></summary></details>
      </section>}
      {note && !showWaitingNotes && <section className="real-ai-notes" aria-label="AI Notes"><button className="notes-back" onClick={backFromNotes} aria-label="返回">‹</button>
        {noteOperation?.errorCode && <p className="note-task-status">{noteOperation.stage === 'nodes_saved' ? '节点已添加到图谱，AI 聚类暂未完成。' : '处理尚未完成，内容已保存'}{' '}<button className="note-action" type="button" disabled={retrying !== null} onClick={() => void retryTask(noteOperation)}>{retrying === noteOperation.operationId ? '正在重试…' : noteOperation.stage === 'nodes_saved' ? '再次尝试' : '继续处理'}</button></p>}
        {submission?.issue && !noteOperation?.errorCode && <p className="note-task-status" role="status">{submission.issue}</p>}
        {retryIssue && retryIssue.id === noteOperation?.operationId && <p className="note-task-status" role="status">{retryIssue.message}</p>}
        <NoteEditor key={note.id} note={note} userId={userId} invalid={note.cleanedOriginal === null && note.title === invalidResultTitle} onSaved={() => { void refresh(); }} />
      </section>}
    </aside>
    {active && <aside ref={previewDrawer} className="right-drawer right-drawer--open right-drawer--preview" aria-label="节点详情预览"
      onPointerEnter={event => { if (event.pointerType === 'mouse') cancelPreviewClose(); }}
      onPointerLeave={event => { if (event.pointerType === 'mouse') schedulePreviewClose(); }}>
      <button className="drawer-close" onClick={clearHover} aria-label="关闭节点详情预览">×</button>
      {contextContent(active.themeId, active.id)}
    </aside>}
    {deleteNoteId && <dialog ref={deleteDialog} className="note-delete-dialog" aria-labelledby="delete-note-title" aria-describedby="delete-note-description"
      onCancel={event => { event.preventDefault(); if (!deleting) setDeleteNoteId(null); }}>
      <h2 id="delete-note-title">是否删除这篇笔记？</h2>
      <p id="delete-note-description">此操作将删除这篇记录以及它在脑图中的 {deleteNodeCount} 个节点。一旦删除，数据将无法恢复。</p>
      {deleteError && <p className="delete-error" role="alert">{deleteError}</p>}
      <div className="note-delete-actions">
        <button type="button" autoFocus disabled={deleting} onClick={() => setDeleteNoteId(null)}>取消</button>
        <button type="button" className="note-delete-confirm" disabled={deleting} onClick={() => void deleteRecord()}>{deleting ? '删除中…' : '永久删除'}</button>
      </div>
    </dialog>}
    {typing && draft && <section ref={captureSheet} className="capture-sheet capture-sheet--typing" aria-label="文字输入"><button className="sheet-close" onClick={closePresentation} aria-label="关闭输入">×</button>
      <textarea className="sheet-text sheet-text--typing" autoFocus placeholder="在这里写下此刻的想法…" aria-describedby={inputIssue ? 'capture-input-issue' : undefined} value={draft.text} maxLength={MAX_INPUT_LENGTH} readOnly={draft.submitted}
        onChange={event => { const next = { ...draft, text: event.target.value, submitted: false }; setInputIssue(''); updateDraft(next); if (!saveLocal(next)) setInputIssue('本机草稿保存失败，请保持页面打开并保留输入'); }} />
      {inputIssue && <p id="capture-input-issue" className="capture-input-issue" role="status">{inputIssue}</p>}
      <footer className="type-sheet-foot"><button className="organize" disabled={draft.submitted} onClick={() => {
        try { parseSubmitNote({ operationId: draft.operationId, content: draft.text }); }
        catch { setInputIssue(inputValidationMessage); return; }
        const submitted = { ...draft, submitted: true };
        if (!saveLocal(submitted)) { setInputIssue('本机暂存失败，输入已保留，请重试。'); return; }
        startRect.current = captureSheet.current?.getBoundingClientRect() ?? null;
        updateDraft(submitted); foreground.current = draft.operationId; setNotice(''); showTyping(false);
        setSubmission({ id: draft.operationId, text: draft.text, landed: false }); void accept(submitted);
      }}>开始整理吧</button></footer>
    </section>}
    {moving && <section ref={motionSheet} className="right-drawer right-drawer--notes capture-conveyor" aria-label="提交文字">
      <div className="sheet-text sheet-text--typing capture-conveyor-text">{submission.text}</div>
    </section>}
  </main>;
}
