import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Folder,
  FolderOpen,
  HardDrive,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { SearchInput } from '../ui/SearchInput';
import {
  formatBytes,
  formatRelativeTime,
  type AgentSessionItem,
  type AgentSessionListResponse,
} from '../../services/dataManagerService';
import { SessionNavigator } from '../workspace/features/SessionNavigator';
import {
  UNASSIGNED_PROJECT_KEY,
  UNASSIGNED_PROJECT_LABEL,
  filterAndGroupAgentSessions,
  formatShortSessionId,
  type AgentSessionKindFilter,
  type AgentSessionSortMode,
} from './agentSessionGrouping';

interface AgentSessionGroupListProps {
  agentId: string;
  agentName: string;
  response?: AgentSessionListResponse;
  loading: boolean;
  error?: string | null;
  selectedPaths: Set<string>;
  onChangeSelectedPaths: (next: Set<string>) => void;
  onRefresh: () => void;
  onOpenLocation: (path: string) => void;
  onExportSessions: (paths: string[]) => void;
  onDeleteSessions: (sessions: AgentSessionItem[]) => void;
  onSwitchToStorage: () => void;
}

export function AgentSessionGroupList({
  agentId,
  agentName,
  response,
  loading,
  error,
  selectedPaths,
  onChangeSelectedPaths,
  onRefresh,
  onOpenLocation,
  onExportSessions,
  onDeleteSessions,
  onSwitchToStorage,
}: AgentSessionGroupListProps) {
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<AgentSessionKindFilter>('all');
  const [sortMode, setSortMode] = useState<AgentSessionSortMode>('recent');
  const [expandedGroups, setExpandedGroups] = useState<string[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const hasAutoExpandedRef = useRef<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const folderHeadings = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Reset filters and auto-expand seed when switching agent.
  useEffect(() => {
    setQuery('');
    setKindFilter('all');
    setExpandedGroups([]);
    hasAutoExpandedRef.current = null;
  }, [agentId]);

  const rawSessions = response?.sessions ?? [];
  const hasSubagents = useMemo(
    () => rawSessions.some((s) => s.sessionKind === 'subagent'),
    [rawSessions],
  );

  const groups = useMemo(
    () =>
      filterAndGroupAgentSessions(rawSessions, {
        query,
        kind: hasSubagents ? kindFilter : 'all',
        sort: sortMode,
      }),
    [hasSubagents, kindFilter, query, rawSessions, sortMode],
  );

  // Auto-expand the first 2 project groups on initial load, or all matches when searching.
  useEffect(() => {
    if (query.trim()) {
      setExpandedGroups(groups.map((g) => g.cwd));
      return;
    }
    if (groups.length > 0 && hasAutoExpandedRef.current !== agentId) {
      hasAutoExpandedRef.current = agentId;
      setExpandedGroups(groups.slice(0, 2).map((g) => g.cwd));
    }
  }, [agentId, groups, query]);

  const resolveLabel = useCallback((cwd: string, projectName?: string | null) => {
    if (projectName?.trim()) return projectName.trim();
    if (cwd === UNASSIGNED_PROJECT_KEY) return UNASSIGNED_PROJECT_LABEL;
    const normalized = cwd.replace(/\\/g, '/').replace(/\/$/, '');
    const parts = normalized.split('/').filter(Boolean);
    return parts[parts.length - 1] || cwd;
  }, []);

  const toggleGroup = (cwd: string) => {
    setExpandedGroups((prev) =>
      prev.includes(cwd) ? prev.filter((item) => item !== cwd) : [...prev, cwd],
    );
  };

  const selectableSessions = useMemo(
    () => groups.flatMap((g) => g.sessions.filter((s) => Boolean(s.sourcePath))),
    [groups],
  );

  const selectedDeletableSessions = useMemo(
    () =>
      rawSessions.filter(
        (s) => s.canDeleteSingle && s.sourcePath && selectedPaths.has(s.sourcePath),
      ),
    [rawSessions, selectedPaths],
  );

  const allSelectableChecked =
    selectableSessions.length > 0 &&
    selectableSessions.every((s) => selectedPaths.has(s.sourcePath));

  const toggleAllSelectable = () => {
    const next = new Set(selectedPaths);
    if (allSelectableChecked) {
      selectableSessions.forEach((s) => next.delete(s.sourcePath));
    } else {
      selectableSessions.forEach((s) => next.add(s.sourcePath));
    }
    onChangeSelectedPaths(next);
  };

  const toggleGroupSelection = (groupSessions: AgentSessionItem[]) => {
    const paths = groupSessions.filter((s) => Boolean(s.sourcePath)).map((s) => s.sourcePath);
    if (paths.length === 0) return;
    const next = new Set(selectedPaths);
    const allChecked = paths.every((p) => next.has(p));
    if (allChecked) paths.forEach((p) => next.delete(p));
    else paths.forEach((p) => next.add(p));
    onChangeSelectedPaths(next);
  };

  const toggleSessionSelection = (sourcePath: string) => {
    const next = new Set(selectedPaths);
    if (next.has(sourcePath)) next.delete(sourcePath);
    else next.add(sourcePath);
    onChangeSelectedPaths(next);
  };

  const handleCopyId = async (sessionId: string) => {
    try {
      await navigator.clipboard.writeText(sessionId);
      setCopiedId(sessionId);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId((cur) => (cur === sessionId ? null : cur));
      }, 1200);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  const formatTurnLabel = (count: number) => {
    if (agentId === 'antigravity' || agentId === 'antigravity_ide') {
      return `${count} 步`;
    }
    return `${count} 轮`;
  };

  return (
    <section className="codex-session-manager dm-grouped-sessions">
      <div className="dm-session-tools">
        <div className="dm-session-tools-group">
          <div className="dm-session-search">
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder="搜索会话、项目或 ID"
              ariaLabel="搜索会话"
            />
          </div>
          {query && (
            <button
              type="button"
              className="dt-btn"
              onClick={() => setQuery('')}
            >
              <X size={14} />
              清空
            </button>
          )}
          {hasSubagents && (
            <select
              className="dt-select"
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value as AgentSessionKindFilter)}
              aria-label="会话类型筛选"
            >
              <option value="all">全部会话</option>
              <option value="conversation">主对话</option>
              <option value="subagent">子代理</option>
            </select>
          )}
          <select
            className="dt-select"
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as AgentSessionSortMode)}
            aria-label="会话排序"
          >
            <option value="recent">按最近更新</option>
            <option value="size">按占用空间</option>
          </select>
        </div>

        <div className="dm-session-tools-group">
          <button
            type="button"
            className="dt-btn"
            disabled={loading}
            onClick={onRefresh}
            title="刷新会话"
          >
            <RefreshCw size={14} className={loading ? 'icon-spin' : undefined} />
            刷新
          </button>

          {selectableSessions.length > 0 && (
            <button
              type="button"
              className="dt-btn"
              onClick={toggleAllSelectable}
            >
              {allSelectableChecked ? <X size={14} /> : <Check size={14} />}
              {allSelectableChecked ? '取消全选' : `全选 (${selectableSessions.length})`}
            </button>
          )}

          {selectedPaths.size > 0 && (
            <>
              <button
                type="button"
                className="dt-btn"
                onClick={() => onExportSessions([...selectedPaths])}
              >
                <Download size={14} />
                导出 ({selectedPaths.size})
              </button>
              <button
                type="button"
                className="dt-btn dt-danger"
                disabled={selectedDeletableSessions.length === 0}
                onClick={() => onDeleteSessions(selectedDeletableSessions)}
              >
                <Trash2 size={14} />
                移入回收站 ({selectedDeletableSessions.length})
              </button>
            </>
          )}
        </div>
      </div>

      {response?.note && (
        <div className="dm-warn-box">
          <AlertTriangle size={14} />
          <span>{response.note}</span>
        </div>
      )}

      {error && <div className="dt-notice is-error">{error}</div>}

      <SessionNavigator
        groups={groups}
        headings={folderHeadings}
        expanded={expandedGroups}
        setExpanded={setExpandedGroups}
        resolveLabel={resolveLabel}
      />

      {loading && !response ? (
        <div className="empty-state dm-session-empty-box">
          <span>正在解析 {agentName} 会话记录…</span>
        </div>
      ) : groups.length === 0 ? (
        <div className="empty-state dm-session-empty-box">
          <Folder size={36} className="empty-icon" />
          <h3>
            {query.trim() ? '未找到匹配的会话' : '暂无可展示的结构化会话'}
          </h3>
          <p>
            {response?.note
              ? '可直接前往「清理空间」查看或清理该平台的文件。'
              : query.trim()
                ? '请尝试调整标题、项目或会话 ID 关键词。'
                : `未在 ${agentName} 的本地历史索引中检测到对话记录。`}
          </p>
          {!query.trim() && (
            <button type="button" className="dt-btn" onClick={onSwitchToStorage}>
              <HardDrive size={13} />
              切换到「清理空间」
            </button>
          )}
        </div>
      ) : (
        <div className="codex-session-manager__list">
          {groups.map((group) => {
            const isExpanded = expandedGroups.includes(group.cwd);
            const groupSelectable = group.sessions.filter((s) => Boolean(s.sourcePath));
            const allGroupSelected =
              groupSelectable.length > 0 &&
              groupSelectable.every((s) => selectedPaths.has(s.sourcePath));

            return (
              <section className="codex-session-folder" key={group.cwd}>
                <div className="codex-session-folder__row">
                  <div className="codex-session-folder__left">
                    <button
                      type="button"
                      className="codex-session-folder__expand"
                      aria-expanded={isExpanded}
                      aria-label={isExpanded ? '收起项目' : '展开项目'}
                      onClick={() => toggleGroup(group.cwd)}
                    >
                      {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                    </button>
                    {groupSelectable.length > 0 && (
                      <input
                        type="checkbox"
                        className="dt-checkbox codex-session-folder__checkbox"
                        checked={allGroupSelected}
                        onChange={() => toggleGroupSelection(group.sessions)}
                        aria-label={`选择项目 ${group.projectName} 的会话`}
                      />
                    )}
                    <Folder size={15} className="codex-session-folder__icon" />
                    <button
                      type="button"
                      className="codex-session-folder__label"
                      ref={(node) => {
                        if (node) folderHeadings.current.set(group.cwd, node);
                        else folderHeadings.current.delete(group.cwd);
                      }}
                      aria-expanded={isExpanded}
                      title={
                        group.cwd === UNASSIGNED_PROJECT_KEY
                          ? UNASSIGNED_PROJECT_LABEL
                          : group.cwd
                      }
                      onClick={() => toggleGroup(group.cwd)}
                    >
                      {resolveLabel(group.cwd, group.projectName)}
                    </button>
                    <span className="workspace-folder-count">{group.sessions.length}</span>
                  </div>
                  <span className="codex-session-folder__time">
                    {group.latestUpdatedAt > 0
                      ? formatRelativeTime(group.latestUpdatedAt)
                      : '时间未知'}
                  </span>
                </div>

                {isExpanded && (
                  <div className="codex-session-folder__children">
                    {group.sessions.map((sess) => {
                      const canSelect = Boolean(sess.sourcePath);
                      const checked = canSelect && selectedPaths.has(sess.sourcePath);
                      const isCopied = copiedId === sess.sessionId;
                      return (
                        <div className="codex-session-row" key={`${sess.sessionId}-${sess.sourcePath}`}>
                          <div className="codex-session-row__left">
                            {canSelect && (
                              <input
                                type="checkbox"
                                className="dt-checkbox codex-session-row__checkbox"
                                checked={checked}
                                onChange={() => toggleSessionSelection(sess.sourcePath)}
                                aria-label={`选择会话 ${sess.title}`}
                              />
                            )}
                            <div className="codex-session-row__content">
                              <div className="dm-agent-name-line">
                                <span className="codex-session-row__title" title={sess.title}>
                                  {sess.title}
                                </span>
                                {sess.sessionKind === 'subagent' && (
                                  <span className="dt-tag">子代理</span>
                                )}
                                {sess.status && (
                                  <span className="dt-tag">{sess.status}</span>
                                )}
                              </div>
                              <span className="codex-session-row__meta">
                                <span className="codex-session-row__session-id" title={sess.sessionId}>
                                  会话 ID: {formatShortSessionId(sess.sessionId)}
                                </span>
                                {sess.messageCount != null && sess.messageCount > 0
                                  ? ` · ${formatTurnLabel(sess.messageCount)}`
                                  : ''}
                                {sess.workspacePath ? ` · ${sess.workspacePath}` : ''}
                              </span>
                            </div>
                          </div>

                          <div className="codex-session-row__right">
                            <button
                              type="button"
                              className={`codex-session-row__copy-button${isCopied ? ' is-copied' : ''}`}
                              onClick={() => void handleCopyId(sess.sessionId)}
                              title="复制会话 ID"
                              aria-label="复制会话 ID"
                            >
                              {isCopied ? <Check size={14} /> : <Copy size={14} />}
                            </button>
                            {sess.sourcePath && (
                              <button
                                type="button"
                                className="codex-session-row__copy-button"
                                onClick={() => onOpenLocation(sess.sourcePath)}
                                title="打开位置"
                                aria-label="打开位置"
                              >
                                <FolderOpen size={14} />
                              </button>
                            )}
                            {sess.canExport && sess.sourcePath && (
                              <button
                                type="button"
                                className="codex-session-row__copy-button"
                                onClick={() => onExportSessions([sess.sourcePath])}
                                title="导出会话"
                                aria-label="导出会话"
                              >
                                <Download size={14} />
                              </button>
                            )}
                            {sess.canDeleteSingle && sess.sourcePath && (
                              <button
                                type="button"
                                className="codex-session-row__copy-button"
                                onClick={() => onDeleteSessions([sess])}
                                title="移入回收站"
                                aria-label="移入回收站"
                              >
                                <Trash2 size={14} />
                              </button>
                            )}
                            {sess.sizeBytes > 0 && (
                              <span className="codex-session-row__tokens">
                                {formatBytes(sess.sizeBytes)}
                              </span>
                            )}
                            <span className="codex-session-row__time">
                              {sess.updatedAtMs ? formatRelativeTime(sess.updatedAtMs) : '时间未知'}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </section>
  );
}
