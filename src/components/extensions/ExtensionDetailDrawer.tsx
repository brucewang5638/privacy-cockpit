import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  FolderSymlink,
  Globe2,
  Pencil,
  PlugZap,
  Plus,
  Power,
  Send,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import type { McpServerSpec, SkillDetail } from '../../types/clientExtensions';
import { COCKPIT_LIBRARY_SOURCE } from '../../types/clientExtensions';
import * as api from '../../services/clientExtensionsService';
import { openAgentDataPath } from '../../services/dataManagerService';
import { renderPlatformIcon } from '../../utils/platformMeta';
import type { PlatformId } from '../../types/platform';
import {
  buildPlan,
  isActive,
  unknownServer,
  type Column,
  type Kind,
  type Row,
  type Target,
} from '../client-extensions/matrix';
import { targetName, targetPath } from '../client-extensions/Elements';
import type { Save } from '../client-extensions/useInventory';
import {
  cleanDisplayPath,
  explainMcpVariantDiff,
  getBuiltinSourceLabel,
  getMcpEndpointPreview,
  getTargetSpecSummary,
  isSensitiveKeyName,
  isSourceOnlyPlatform,
  parentDirOf,
  resolveAgentPlatformId,
} from './extensionsModel';

interface ExtensionDetailDrawerProps {
  kind: Kind;
  row: Row | null;
  targets: Target[];
  columns: Column[];
  busy: boolean;
  save: Save;
  onClose: () => void;
  onEditMcp: (editor: {
    name?: string;
    spec?: McpServerSpec;
    targetId?: string;
    create: boolean;
  }) => void;
  onRequestRemove: (row: Row, site: Target | null) => void;
  onOpenDeploy: (rows: Row[], replace?: boolean, source?: string) => void;
  onJumpAgent?: (platformId: string) => void;
  onNotice?: (text: string, error?: boolean) => void;
}

export function ExtensionDetailDrawer({
  kind,
  row,
  targets,
  columns,
  busy,
  save,
  onClose,
  onEditMcp,
  onRequestRemove,
  onOpenDeploy,
  onJumpAgent,
  onNotice,
}: ExtensionDetailDrawerProps) {
  const [showSecrets, setShowSecrets] = useState(false);
  const [showPaths, setShowPaths] = useState(false);
  const [showDoc, setShowDoc] = useState(false);
  const [skillDetail, setSkillDetail] = useState<SkillDetail | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setShowSecrets(false);
    setShowPaths(false);
    setShowDoc(false);
    setSkillDetail(null);
    setDocError('');
    setCopied(false);
  }, [row?.id, kind]);

  useEffect(() => {
    if (!row || !showDoc || kind !== 'skills') return;
    if (skillDetail && skillDetail.skillId === row.id) return;
    let live = true;
    setDocLoading(true);
    setDocError('');
    const sourceTarget =
      'skillId' in row.entry && row.entry.inLibrary
        ? COCKPIT_LIBRARY_SOURCE
        : 'skillId' in row.entry
          ? row.entry.canonicalSourceTargetId
          : null;
    api
      .getSkillDetail(
        row.id,
        row.entry.isBuiltin && sourceTarget === COCKPIT_LIBRARY_SOURCE
          ? null
          : sourceTarget,
      )
      .then((res) => {
        if (live) setSkillDetail(res);
      })
      .catch((err) => {
        if (live) setDocError(String(err));
      })
      .finally(() => {
        if (live) setDocLoading(false);
      });
    return () => {
      live = false;
    };
  }, [kind, row, showDoc, skillDetail]);

  if (!row) return null;

  const isMcp = kind === 'mcp';
  const mcpEntry = 'serverId' in row.entry ? row.entry : null;
  const spec = mcpEntry?.canonicalSpec ?? null;
  const preview = spec ? getMcpEndpointPreview(spec) : null;
  const envEntries = spec ? Object.entries(spec.env ?? {}) : [];
  const headerEntries = spec ? Object.entries(spec.headers ?? {}) : [];

  const relevantTargets = targets
    .filter(
      (t) =>
        !isSourceOnlyPlatform(t.platformKey) &&
        (row.sites.has(t.targetId) || t.detected || Boolean(t.readError)),
    )
    .sort((a, b) => {
      const aPlacement = row.sites.get(a.targetId);
      const bPlacement = row.sites.get(b.targetId);
      const aRank = isActive(aPlacement) ? 0 : aPlacement ? 1 : 2;
      const bRank = isActive(bPlacement) ? 0 : bPlacement ? 1 : 2;
      if (aRank !== bRank) return aRank - bRank;
      return targetName(a, columns).localeCompare(targetName(b, columns));
    });

  const handleOpenPath = async (rawPath: string | null | undefined) => {
    const dir = parentDirOf(rawPath);
    if (!dir) return;
    try {
      await openAgentDataPath(dir);
    } catch (err) {
      onNotice?.(`无法打开目录：${err instanceof Error ? err.message : String(err)}`, true);
    }
  };

  const handleSaveToLibrary = () => {
    const firstSource = row.entry.placements[0]?.targetId;
    if (isMcp && spec) {
      void save(() => api.saveMcpLibrary({ serverId: row.id, spec, create: true }));
    } else if (!isMcp && firstSource) {
      void save(() => api.importSkill(row.id, firstSource));
    }
  };

  const handleQuickEnable = async (site: Target) => {
    const plan = buildPlan([row], [site], new Map(), false);
    if (plan.shared.length || plan.missing.length || plan.unavailable) {
      onOpenDeploy([row], false);
      return;
    }
    await save(() => (isMcp ? api.syncMcp(plan.mcp) : api.syncSkill(plan.skills)));
  };

  const handleCopyDoc = async () => {
    if (!skillDetail?.skillMdContent) return;
    try {
      await writeText(skillDetail.skillMdContent);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch (err) {
      setDocError(String(err));
    }
  };

  const HeaderIcon = row.entry.isBuiltin
    ? PlugZap
    : spec?.transport === 'stdio'
      ? Terminal
      : spec
        ? Globe2
        : BookOpen;

  return (
    <div
      className="ss-vault-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        className="ss-acc-drawer ex-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`${row.title} 详情`}
      >
        <header className="ss-acc-drawer-head">
          <div className="ex-drawer-title-wrap">
            <span className="ex-item-icon is-drawer">
              <HeaderIcon size={16} />
            </span>
            <div className="ex-drawer-heading">
              <strong>{row.title}</strong>
              <div className="ex-badges">
                {preview && (
                  <span
                    className={`ex-pill ${
                      preview.kind === 'remote_http'
                        ? 'is-info'
                        : preview.kind === 'local_http'
                          ? 'is-local-svc'
                          : 'is-safe'
                    }`}
                  >
                    {preview.badge}
                  </span>
                )}
                {row.entry.isBuiltin && (
                  <span className="dt-tag">{getBuiltinSourceLabel(row, targets)}</span>
                )}
                {!row.entry.isBuiltin && row.entry.inLibrary && (
                  <span className="dt-tag">公共库</span>
                )}
                {row.differs && (
                  <span className="ex-pill is-warn">
                    <AlertTriangle size={11} /> 多端不一致
                  </span>
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="dt-btn-ghost dt-btn-icon"
            aria-label="关闭详情"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </header>

        <div className="ex-drawer-body">
          {/* Section 1: Config & Privacy Boundary */}
          <section className="dt-section">
            <div className="dt-section-head">
              <h2 className="dt-section-label">
                {isMcp ? '运行方式与联网说明' : '技能说明与文档'}
              </h2>
              {isMcp && [...envEntries, ...headerEntries].some(([k]) => isSensitiveKeyName(k)) && (
                <button
                  type="button"
                  className="dt-btn-ghost ex-mini-btn"
                  onClick={() => setShowSecrets((v) => !v)}
                >
                  {showSecrets ? <EyeOff size={12} /> : <Eye size={12} />}
                  <span>{showSecrets ? '隐藏密钥值' : '显示密钥值'}</span>
                </button>
              )}
            </div>

            <div className="dt-group">
              {isMcp && spec ? (
                <>
                  <div className="dt-row dt-row-stack">
                    <span className="dt-row-label">
                      {preview?.kind === 'local_cmd'
                        ? '本机启动命令（不直接联网）'
                        : preview?.kind === 'local_http'
                          ? '本机软件端口（仅访问本机 127.0.0.1 / localhost）'
                          : '联网服务地址（会向外部域名发请求）'}
                    </span>
                    <code className="ex-code-block">
                      {spec.transport === 'stdio'
                        ? [spec.command, ...spec.args].filter(Boolean).join(' ') || '—'
                        : spec.url || '—'}
                    </code>
                    {spec.cwd && (
                      <span className="dt-row-desc">工作目录：{spec.cwd}</span>
                    )}
                    {spec.bearerTokenEnvVar && (
                      <span className="dt-row-desc">
                        认证环境变量：{spec.bearerTokenEnvVar}
                      </span>
                    )}
                  </div>

                  {(envEntries.length > 0 || headerEntries.length > 0) && (
                    <div className="dt-row dt-row-stack">
                      <span className="dt-row-label">
                        环境变量 / 请求头（共 {envEntries.length + headerEntries.length} 项）
                      </span>
                      <div className="ex-kv-list">
                        {[...envEntries, ...headerEntries].map(([k, v]) => {
                          const sensitive = isSensitiveKeyName(k);
                          return (
                            <div key={k} className="ex-kv-row">
                              <span className="ex-kv-key">
                                {k}
                                {sensitive && <span className="dt-tag" style={{ marginLeft: 5 }}>密钥</span>}
                              </span>
                              <span className="ex-kv-val">
                                {sensitive && !showSecrets ? '••••••••' : v}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="dt-row dt-row-stack">
                  <span className="dt-row-label">说明</span>
                  <p className="ex-desc-text">
                    {row.entry.description || '该技能未提供描述信息。'}
                  </p>
                  <div className="ex-inline-actions">
                    <button
                      type="button"
                      className="dt-btn"
                      onClick={() => setShowDoc((v) => !v)}
                    >
                      <BookOpen size={13} />
                      <span>{showDoc ? '收起 SKILL.md' : '查看 SKILL.md'}</span>
                    </button>
                  </div>
                  {showDoc && (
                    <div className="ex-doc-box">
                      {docLoading && <span className="dt-row-desc">正在读取 SKILL.md…</span>}
                      {docError && (
                        <span className="ex-error-text">{docError}</span>
                      )}
                      {skillDetail && (
                        <>
                          <div className="ex-doc-head">
                            <strong>SKILL.md · {skillDetail.files.length} 个文件</strong>
                            <button
                              type="button"
                              className="dt-btn-ghost ex-mini-btn"
                              onClick={() => void handleCopyDoc()}
                            >
                              <Copy size={12} />
                              <span>{copied ? '已复制' : '复制全文'}</span>
                            </button>
                          </div>
                          <pre className="ex-doc-pre">{skillDetail.skillMdContent}</pre>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}

              {(isMcp && !row.entry.isBuiltin && spec) ||
              (!row.entry.inLibrary && !row.entry.isBuiltin) ||
              row.differs ? (
                <div className="dt-row ex-action-row">
                  <div className="ex-inline-actions">
                    {isMcp && !row.entry.isBuiltin && spec && (
                      <button
                        type="button"
                        className="dt-btn"
                        disabled={busy}
                        onClick={() => onEditMcp({ name: row.id, spec, create: false })}
                      >
                        <Pencil size={12} />
                        <span>编辑标准配置</span>
                      </button>
                    )}
                    {!row.entry.inLibrary && !row.entry.isBuiltin && (
                      <button
                        type="button"
                        className="dt-btn"
                        disabled={busy}
                        onClick={handleSaveToLibrary}
                      >
                        <Plus size={12} />
                        <span>保存到公共库</span>
                      </button>
                    )}
                    {row.differs && (
                      <button
                        type="button"
                        className="dt-btn-primary"
                        disabled={busy}
                        onClick={() => onOpenDeploy([row], true)}
                      >
                        <Send size={12} />
                        <span>同步统一配置</span>
                      </button>
                    )}
                  </div>
                </div>
              ) : null}
            </div>
          </section>

          {/* Section 2: Per-Agent Installations */}
          <section className="dt-section">
            <div className="dt-section-head">
              <h2 className="dt-section-label">
                在各 AI 工具中的状态（{relevantTargets.length}）
              </h2>
              <button
                type="button"
                className="dt-btn-ghost ex-mini-btn"
                onClick={() => setShowPaths((v) => !v)}
              >
                {showPaths ? <EyeOff size={12} /> : <Eye size={12} />}
                <span>{showPaths ? '隐藏路径' : '显示路径'}</span>
              </button>
            </div>
            <div className="dt-group">
              {relevantTargets.length === 0 ? (
                <div className="dt-row dt-row-note">
                  <span>暂未检测到支持该扩展的本地 Agent 客户端。</span>
                </div>
              ) : (
                relevantTargets.map((site) => {
                  const placement = row.sites.get(site.targetId);
                  const active = isActive(placement);
                  const locked = isMcp ? site.mcpReadOnly : site.skillsReadOnly;
                  const unknown = Boolean(site.readError || unknownServer(placement));
                  const rawPathStr =
                    placement && 'skillPath' in placement
                      ? placement.skillPath
                      : targetPath(site, kind);
                  const displayPath = cleanDisplayPath(rawPathStr);
                  const normalizedId = resolveAgentPlatformId(site.platformKey);
                  const label = targetName(site, columns);
                  const inherited =
                    placement && 'skillPath' in placement ? placement.inheritedFrom : null;
                  const variant = Boolean(placement && !placement.matchesCanonical);
                  const diffInfo =
                    isMcp && variant && spec && placement && 'spec' in placement
                      ? explainMcpVariantDiff(spec, placement.spec)
                      : null;

                  return (
                    <div
                      key={site.targetId}
                      className={`dt-row ex-target-row${!active ? ' is-inactive' : ''}`}
                    >
                      <div className="ex-target-left">
                        <span className="ex-target-icon">
                          {renderPlatformIcon(normalizedId as PlatformId, 16)}
                        </span>
                        <div className="dt-row-info">
                          <div className="ex-title-line">
                            <button
                              type="button"
                              className="ex-link-btn"
                              onClick={() => onJumpAgent?.(normalizedId)}
                            >
                              {label}
                            </button>
                            {active ? (
                              <span className="ex-pill is-safe">
                                ● {isMcp ? '已开启' : '已安装'}
                              </span>
                            ) : (
                              <span className="ex-pill is-muted">
                                {isMcp ? (placement ? '已停用' : '未启用') : '未安装'}
                              </span>
                            )}
                            {locked && <span className="dt-tag">只读</span>}
                            {inherited && (
                              <span className="dt-tag">
                                <FolderSymlink size={10} /> 多工具共用
                              </span>
                            )}
                            {variant && <span className="ex-pill is-warn">不一致</span>}
                            {unknown && <span className="ex-pill is-err">解析异常</span>}
                          </div>
                          {diffInfo && (
                            <span className="ex-diff-reason">
                              差异原因：{diffInfo.summary}
                            </span>
                          )}
                          {(showPaths || site.readError) && (
                            <span className="dt-row-mono" title={site.readError || displayPath}>
                              {site.readError || displayPath || '—'}
                            </span>
                          )}
                          {isMcp && row.differs && placement && (
                            <span
                              className="dt-row-desc ex-mono"
                              title={cleanDisplayPath(getTargetSpecSummary(row, site.targetId))}
                            >
                              实际配置：{cleanDisplayPath(getTargetSpecSummary(row, site.targetId)) || '—'}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="dt-row-control">
                        {isMcp && row.differs && placement && (
                          <button
                            type="button"
                            className="dt-btn ex-mini-btn"
                            title={`以 ${label} 的配置为准同步到其他 AI`}
                            disabled={busy}
                            onClick={() => onOpenDeploy([row], true, site.targetId)}
                          >
                            以此为准
                          </button>
                        )}
                        {rawPathStr && (
                          <button
                            type="button"
                            className="dt-btn-ghost dt-btn-icon"
                            title="打开所在目录"
                            onClick={() => void handleOpenPath(rawPathStr)}
                          >
                            <FolderOpen size={13} />
                          </button>
                        )}

                        {isMcp && placement && 'enabled' in placement && !unknown ? (
                          <>
                            {locked ? (
                              placement.enabled ? (
                                <span className="ex-pill is-safe">
                                  <Check size={11} /> 已开启
                                </span>
                              ) : (
                                <span className="dt-row-desc">已停用</span>
                              )
                            ) : placement.enabled ? (
                              <button
                                type="button"
                                className="dt-btn ex-mini-btn ex-remove-btn"
                                aria-label={`关闭 ${label} · ${row.title}`}
                                disabled={busy}
                                onClick={() => {
                                  void save(() =>
                                    api.toggleMcp({
                                      serverId: row.id,
                                      targetId: site.targetId,
                                      enabled: false,
                                    }),
                                  );
                                }}
                              >
                                <Power size={12} />
                                <span>关闭</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="dt-btn-primary ex-mini-btn"
                                aria-label={`开启 ${label} · ${row.title}`}
                                disabled={busy}
                                onClick={() => {
                                  void save(() =>
                                    api.toggleMcp({
                                      serverId: row.id,
                                      targetId: site.targetId,
                                      enabled: true,
                                    }),
                                  );
                                }}
                              >
                                <Plus size={12} />
                                <span>开启</span>
                              </button>
                            )}
                            {!locked && (
                              <>
                                <button
                                  type="button"
                                  className="dt-btn-ghost dt-btn-icon"
                                  title="编辑此 Agent 专属配置"
                                  disabled={busy}
                                  onClick={() =>
                                    onEditMcp({
                                      name: row.id,
                                      spec: placement.spec,
                                      targetId: site.targetId,
                                      create: false,
                                    })
                                  }
                                >
                                  <Pencil size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="dt-btn-ghost dt-btn-icon"
                                  title={`从 ${label} 移除`}
                                  disabled={busy}
                                  onClick={() => onRequestRemove(row, site)}
                                >
                                  <Trash2 size={12} />
                                </button>
                              </>
                            )}
                          </>
                        ) : !isMcp && placement ? (
                          !locked ? (
                            <button
                              type="button"
                              className="dt-btn ex-mini-btn ex-remove-btn"
                              disabled={busy}
                              onClick={() =>
                                onRequestRemove(
                                  row,
                                  inherited
                                    ? targets.find((x) => x.targetId === inherited) ?? site
                                    : site,
                                )
                              }
                            >
                              <Trash2 size={12} />
                              <span>移除</span>
                            </button>
                          ) : (
                            <span className="ex-pill is-safe">
                              <Check size={11} /> 已装
                            </span>
                          )
                        ) : !locked && !unknown ? (
                          <button
                            type="button"
                            className="dt-btn-primary ex-mini-btn"
                            disabled={busy}
                            onClick={() => void handleQuickEnable(site)}
                          >
                            <Plus size={12} />
                            <span>{isMcp ? '开启' : '安装'}</span>
                          </button>
                        ) : (
                          <span className="dt-row-desc">
                            {active ? '已启用' : '—'}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>

        {row.entry.inLibrary && !row.entry.isBuiltin && (
          <footer className="ex-drawer-foot">
            <button
              type="button"
              className="dt-btn ex-danger-btn"
              disabled={busy}
              onClick={() => onRequestRemove(row, null)}
            >
              <Trash2 size={13} />
              <span>从公共库删除</span>
            </button>
          </footer>
        )}
      </aside>
    </div>
  );
}
