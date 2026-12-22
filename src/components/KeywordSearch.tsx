'use client';

import { useLayoutEffect, useMemo, useRef } from 'react';
import type { MindNode, Theme } from '@/shared/domain';
import { searchNodes } from '@/lib/keywordSearch';

export type KeywordSearchState = { input: string; query: string; expanded: string[] };

export function KeywordSearch({ nodes, themes, noteIds, state, onChange, onSource, loading, error, onRetry, focusNodeId }: {
  nodes: readonly MindNode[]; themes: readonly Theme[]; noteIds: ReadonlySet<string>;
  state: KeywordSearchState; onChange: (state: KeywordSearchState) => void;
  onSource: (node: MindNode) => void; loading: boolean; error: string; onRetry: () => void; focusNodeId?: string;
}) {
  const root = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const results = useMemo(() => searchNodes(nodes, state.query), [nodes, state.query]);
  const titles = new Map(themes.map(theme => [theme.id, theme.title]));
  useLayoutEffect(() => {
    const source = focusNodeId ? root.current?.querySelector<HTMLButtonElement>(`[data-search-source="${CSS.escape(focusNodeId)}"]`) : null;
    (source ?? input.current)?.focus({ preventScroll: true });
  }, [focusNodeId]);

  return <section className="keyword-search" ref={root} aria-label="关键词搜索">
    <h1 className="context-title">搜索观点</h1>
    <form className="keyword-search__form" role="search" onSubmit={event => {
      event.preventDefault();
      onChange({ ...state, query: state.input.trim(), expanded: [] });
    }}>
      <label className="sr-only" htmlFor="node-keyword">搜索关键词</label>
      <input ref={input} id="node-keyword" type="search" placeholder="输入关键词，搜索摘要和详情" maxLength={200}
        value={state.input} onChange={event => onChange({ ...state, input: event.target.value })}
        onKeyDown={event => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault(); }} />
      <button type="submit" disabled={loading || !!error || !state.input.trim()}>搜索</button>
    </form>
    {loading ? <p role="status">正在加载观点…</p> : error ? <p role="alert">{error} <button type="button" onClick={onRetry}>重试读取</button></p> : <>
      <p className="keyword-search__status" role="status">{!state.query ? '输入关键词并回车，搜索全部主题和未归类观点。'
        : results.length ? `“${state.query}”：找到 ${results.length} 条观点` : `未找到包含“${state.query}”的观点，试试更短的关键词。`}</p>
      <div className="keyword-search__results">
        {results.map(node => {
          const expanded = state.expanded.includes(node.id);
          const long = node.detail.length > 100 || node.detail.split('\n').length > 4;
          return <article className="search-result" key={node.id}>
            <div className="search-result__body">
              <div className="search-result__content"><strong>{node.label}</strong>
                <p className={expanded ? '' : 'search-result__detail--collapsed'}>{node.detail}</p>
                <span className="search-result__theme">{node.themeId === null ? '尚未归类' : titles.get(node.themeId) ?? '主题已变更'}</span>
              </div>
              <div className="search-result__overlay">
                <button type="button" data-search-source={node.id} disabled={!noteIds.has(node.noteId)}
                  aria-label={`查看「${node.label}」的来源笔记`} onClick={() => onSource(node)}>
                  {noteIds.has(node.noteId) ? '→ 来源笔记' : '来源笔记不可用'}
                </button>
              </div>
            </div>
            {long && <button type="button" className="search-result__expand" aria-expanded={expanded} onClick={() => onChange({ ...state,
              expanded: expanded ? state.expanded.filter(id => id !== node.id) : [...state.expanded, node.id] })}>{expanded ? '收起详情' : '展开详情'}</button>}
          </article>;
        })}
      </div>
    </>}
  </section>;
}
