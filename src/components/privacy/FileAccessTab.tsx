import { useState } from 'react';
import { FolderLock } from 'lucide-react';
import type { PrivacyAuditReport } from '../../services/privacyShieldService';
import { createCleanWorkspace, deployAntiprobeRules, isTauriRuntime } from '../../services/privacyShieldService';
import { usePrivacyAuditStore } from '../../stores/usePrivacyAuditStore';
import { Eli5Tip } from '../common/Eli5Tip';

interface FileAccessTabProps {
  report: PrivacyAuditReport | null;
  onRefresh: (ws?: string) => Promise<void>;
  onNotice: (text: string, error?: boolean) => void;
}

const LAYERS = [
  { layer: 'L1', tech: 'AGENTS.md / CLAUDE.md / .cursorrules', role: '行为引导（软约束）', status: '部分生效', tone: 'warning', note: '模型未必 100% 遵守，不可算作硬安全边界。' },
  { layer: 'L2', tech: '.codexignore / .cursorignore / .gitignore', role: '限制部分上下文收集', status: '部分生效', tone: 'warning', note: 'Cursor/Copilot 官方明确指出无法覆盖全部终端与 MCP 访问。' },
  { layer: 'L3', tech: '官方文件权限拒绝策略 & Hooks', role: '受支持操作的检查与阻止', status: '尚未实现', tone: 'muted', note: '待接入 Codex 拒绝读取策略与测试验证。' },
  { layer: 'L4', tech: '操作系统 ACL / Windows Sandbox / WSL2', role: '强制访问边界', status: '不适用', tone: 'muted', note: '高敏感企业项目建议在独立沙箱或虚拟机中运行。' },
];

export function FileAccessTab({ report, onRefresh, onNotice }: FileAccessTabProps) {
  const [cleanProjectName, setCleanProjectName] = useState('safe-proj');
  const [busy, setBusy] = useState<string | null>(null);
  const addEvent = usePrivacyAuditStore((s) => s.addEvent);
  const tauriLive = isTauriRuntime();

  const handleDeploy = async () => {
    setBusy('rules');
    try {
      const res = await deployAntiprobeRules(report?.workspace.workspacePath);
      if (!tauriLive) {
        onNotice('当前为浏览器预览，未向本机写入任何规则文件。', true);
        return;
      }
      addEvent({
        module: 'file',
        action: '部署 L1/L2 防探测与忽略规则',
        resultStatus: 'partial',
        summary: `已更新 ${res.updatedFiles.length} 个文件（仅属软约束，不等同硬隔离）。`,
        targetPath: res.rulesPath,
      });
      onNotice(`已部署规则：${res.rulesPath}（提示：属 L1/L2 软约束）`);
      await onRefresh();
    } catch (err) {
      onNotice(`部署失败：${String(err)}`, true);
    } finally {
      setBusy(null);
    }
  };

  const handleCreateClean = async () => {
    setBusy('clean');
    try {
      const res = await createCleanWorkspace(cleanProjectName);
      addEvent({
        module: 'file',
        action: '创建无用户名短路径洁净工作区',
        resultStatus: 'configured',
        summary: `创建统一共享工作区：${res.path}`,
        targetPath: res.path,
      });
      onNotice(`已创建工作区：${res.path}`);
      await onRefresh(res.path);
    } catch (err) {
      onNotice(String(err), true);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="ps-stack">
      <section className="dt-group ps-card">
        <div className="ps-card-head">
          <div className="ps-card-head-left">
            <FolderLock size={15} style={{ color: 'var(--dt-accent)' }} />
            <span className="ps-card-title">L1–L4 文件访问保护分层</span>
            <Eli5Tip text="不要把部署了 Markdown 规则当成“敏感文件已绝对安全”——不同层级的强制力完全不同。" />
          </div>
          <button type="button" className="dt-btn" disabled={busy !== null} onClick={() => void handleDeploy()}>
            {busy === 'rules' ? '部署中…' : '部署 L1/L2 引导规则'}
          </button>
        </div>

        <div className="ps-layer-list">
          {LAYERS.map((row) => (
            <div key={row.layer} className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span className="dt-tag">{row.layer}</span>
                  <span>{row.tech}</span>
                </span>
                <span className="dt-row-desc">{row.role} · {row.note}</span>
              </div>
              <span className={`ps-badge is-${row.tone}`}>{row.status}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <span className="ps-card-title">全局共享项目工作区（不断上下文）</span>
          <span className="ps-badge is-safe">统一目录</span>
        </div>

        <div className="dt-row">
          <div className="dt-row-info">
            <span className="dt-row-label">共享策略说明</span>
            <span className="dt-row-desc">
              项目代码、文档与经授权上下文全局共用；账号凭据、隐私策略与私人历史对话按账号独立隔离。
            </span>
          </div>
        </div>

        <div className="dt-row">
          <div className="dt-row-info">
            <span className="dt-row-label">当前工作区审计</span>
            <span className="dt-row-mono">
              {report?.backendConnected
                ? report.workspace.workspacePath
                : '未连接桌面后端，无法扫描本机目录与 .env 敏感文件。'}
            </span>
          </div>
          <span
            className={`ps-badge ${
              !report?.backendConnected
                ? 'is-muted'
                : report.workspace.exposesUsernameInPath
                  ? 'is-warning'
                  : 'is-safe'
            }`}
          >
            {!report?.backendConnected
              ? '尚未检查'
              : report.workspace.exposesUsernameInPath
                ? '路径含用户名'
                : '短路径洁净'}
          </span>
        </div>

        <div className="dt-row">
          <div className="dt-row-info">
            <label htmlFor="fa-clean-name" className="dt-row-label">创建无用户名短路径工作区</label>
            <span className="dt-row-mono">C:\work\{cleanProjectName.trim() || 'safe-proj'}</span>
          </div>
          <div className="ps-inline-inputs">
            <input
              id="fa-clean-name"
              type="text"
              className="dt-input dt-input-mono"
              style={{ width: 150 }}
              value={cleanProjectName}
              onChange={(e) => setCleanProjectName(e.target.value)}
            />
            <button
              type="button"
              className="dt-btn-primary"
              disabled={busy !== null}
              onClick={() => void handleCreateClean()}
            >
              创建
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
