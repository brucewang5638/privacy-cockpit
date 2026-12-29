import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Check, RefreshCw, X } from 'lucide-react';
import { getPlatformLabel, renderPlatformIcon } from '../utils/platformMeta';
import { useAgentTreeStore } from '../stores/useAgentTreeStore';
import { useExtensionCoverage } from '../services/extensionCoverageService';
import type { Kind } from '../components/client-extensions/matrix';
import { Eli5Tip } from '../components/common/Eli5Tip';
import ClientExtensionsPage from './ClientExtensionsPage';
import './ExtensionsHubPage.css';

export function ExtensionsHubPage({ initialKind = 'mcp' }: { initialKind?: Kind }) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<Kind>(initialKind);
  const selectedAgent = useAgentTreeStore((s) => s.selectedAgent);
  const primaryAgents = useAgentTreeStore((s) => s.primaryAgents);
  const setSelectedAgent = useAgentTreeStore((s) => s.setSelectedAgent);
  const coverage = useExtensionCoverage();

  const activeCoverage =
    selectedAgent !== 'all' ? coverage.byAgent[selectedAgent] : undefined;

  return (
    <div className="dt-hub">
      <header className="dt-toolbar">
        <div className="dt-toolbar-left">
          {selectedAgent !== 'all' && (
            <button
              type="button"
              className="dt-btn dt-btn-icon"
              title="返回全局一览"
              aria-label="返回全局一览"
              onClick={() => setSelectedAgent('all')}
            >
              <ArrowLeft size={14} />
            </button>
          )}
          {selectedAgent !== 'all' && renderPlatformIcon(selectedAgent, 16)}
          <h1 className="dt-toolbar-title">
            {selectedAgent === 'all'
              ? '技能与 MCP（全局）'
              : `${getPlatformLabel(selectedAgent, t)} 装配检查`}
          </h1>
          <Eli5Tip text="技能和 MCP 是全局统一管理的；这里会帮你核对每个 Agent 到底有没有装齐。" />
          {coverage.isPreview && <span className="dt-tag">预览覆盖数据</span>}
        </div>
        <div className="dt-toolbar-right">
          <div className="dt-segmented" role="tablist" aria-label="技能与 MCP">
            <button
              type="button"
              role="tab"
              aria-selected={kind === 'mcp'}
              className={`dt-seg-btn${kind === 'mcp' ? ' is-active' : ''}`}
              onClick={() => setKind('mcp')}
            >
              MCP 服务器
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={kind === 'skills'}
              className={`dt-seg-btn${kind === 'skills' ? ' is-active' : ''}`}
              onClick={() => setKind('skills')}
            >
              Skills 技能
            </button>
          </div>
          <button type="button" className="dt-btn" onClick={() => coverage.reload()}>
            <RefreshCw size={13} />
            <span>刷新覆盖</span>
          </button>
        </div>
      </header>

      <div className="dt-hub-body ex-body">
        {/* Top Coverage Section */}
        <section className="ex-cov-wrap">
          {selectedAgent === 'all' ? (
            <div className="dt-section">
              <div className="dt-section-head">
                <h2 className="dt-section-label">各 Agent 装配覆盖一览（点击查看单个明细）</h2>
              </div>
              <div className="dt-group ex-cov-grid">
                {primaryAgents.length > 0 ? (
                  primaryAgents.map((pid) => {
                    const cov = coverage.byAgent[pid];
                    const installed = cov ? cov.mcpInstalled + cov.skillsInstalled : 0;
                    const total = cov ? cov.mcpTotal + cov.skillsTotal : 0;
                    const state =
                      total === 0 ? undefined : installed === total ? 'safe' : installed > 0 ? 'warning' : 'risk';
                    return (
                      <button
                        key={pid}
                        type="button"
                        className="ex-cov-card"
                        onClick={() => setSelectedAgent(pid)}
                      >
                        <div className="ex-cov-card-top">
                          {renderPlatformIcon(pid, 16)}
                          <span className="ex-cov-name">{getPlatformLabel(pid, t)}</span>
                          <span className="dt-dot" style={{ opacity: 1, background: state === 'safe' ? 'var(--dt-ok)' : state === 'warning' ? 'var(--dt-warn)' : state === 'risk' ? 'var(--dt-err)' : 'var(--dt-fg-3)' }} />
                        </div>
                        <span className="ex-cov-meta">
                          {cov
                            ? `MCP ${cov.mcpInstalled}/${cov.mcpTotal} · Skill ${cov.skillsInstalled}/${cov.skillsTotal}`
                            : '未检测'}
                        </span>
                      </button>
                    );
                  })
                ) : (
                  <div className="dt-row dt-row-note" style={{ gridColumn: '1 / -1' }}>
                    <span>当前未设置主力 Agent，可在左侧拖动任意平台到「主力 Agent」。</span>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="dt-section">
              <div className="dt-section-head">
                <h2 className="dt-section-label">
                  {getPlatformLabel(selectedAgent, t)} 已装 / 缺失清单
                </h2>
                <button
                  type="button"
                  className="dt-btn-ghost"
                  onClick={() => setSelectedAgent('all')}
                >
                  返回全局一览
                </button>
              </div>
              <div className="dt-group">
                {activeCoverage && activeCoverage.items.length > 0 ? (
                  activeCoverage.items
                    .filter((i) => i.kind === kind)
                    .map((item) => (
                      <div className="dt-row" key={`${item.kind}-${item.id}`}>
                        <div className="dt-row-info">
                          <span className="dt-row-label">{item.name}</span>
                        </div>
                        <span
                          className="dt-status"
                          data-state={item.installed ? 'safe' : 'warning'}
                        >
                          {item.installed ? <Check size={13} /> : <X size={13} />}
                          <span>{item.installed ? '已装上' : '未安装'}</span>
                        </span>
                      </div>
                    ))
                ) : (
                  <div className="dt-row dt-row-note">
                    <span>暂无 {getPlatformLabel(selectedAgent, t)} 的扩展覆盖记录。请在下方全局列表中同步。</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Global Management List */}
        <ClientExtensionsPage key={kind} kind={kind} />
      </div>
    </div>
  );
}
