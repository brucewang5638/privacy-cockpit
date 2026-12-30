import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  KeyRound,
  LifeBuoy,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { PrivacyTabId, ScenarioId } from './PrivacyOverviewTab';

type RemediationKind = 'secret' | 'code' | 'pii';

interface LeakRemediationModalProps {
  open: boolean;
  onClose: () => void;
  onOpenTextChecker: () => void;
  onOpenScenario: (scenario: ScenarioId) => void;
  onOpenTab: (tab: PrivacyTabId) => void;
}

interface StepItem {
  id: string;
  title: string;
  detail: string;
}

const SCENARIO_STEPS: Record<RemediationKind, StepItem[]> = {
  secret: [
    {
      id: 'sec-1',
      title: '立刻去签发平台撤销并重新生成密钥',
      detail: '常见入口：OpenAI（API Keys）、Anthropic Console、GitHub（Tokens / Deploy Keys）、AWS / 阿里云（AccessKey）、数据库管理后台（重置密码）。旧密钥一旦失效，即使被看到也无法再用。',
    },
    {
      id: 'sec-2',
      title: '排查依赖它的服务并核对近期调用记录',
      detail: '更新本地 .env、CI/CD 环境变量与部署配置；检查近 24 小时账单、访问日志或异常调用。',
    },
    {
      id: 'sec-3',
      title: '检查当前项目里还有没有未保护的凭据文件',
      detail: '重点核查 .env、*.pem、*.key、id_rsa 等文件，确认已加入忽略或读取限制范围。',
    },
    {
      id: 'sec-4',
      title: '确认「发送前检查」已开启并做一次实测',
      detail: '在「发送内容」中确认敏感密钥规则为拦截状态，并按引导在对应 AI 客户端里用假样例测试一次。',
    },
  ],
  code: [
    {
      id: 'code-1',
      title: '核对当前 AI 账号的数据留存与训练开关',
      detail: '登录对应 AI 服务官网查看隐私/数据控制设置，确认是否开启「允许用于改进模型」。',
    },
    {
      id: 'code-2',
      title: '关闭客户端里不必要的可选上报',
      detail: '回到「身份与上报」核查可选使用统计、反馈与显式遥测导出是否已关闭。',
    },
    {
      id: 'code-3',
      title: '记录时间与范围，并清理后续提问内容',
      detail: '按公司/团队要求记下误发时间与大致文件范围；后续排查时先用「检查一段文字」去掉敏感行再问 AI。',
    },
  ],
  pii: [
    {
      id: 'pii-1',
      title: '先确认有没有同时混入密码、密钥或令牌',
      detail: '如果只有手机号或邮箱，通常风险低于可登录凭据；若混有 API Key / 密码，请切回「密钥 / 密码」按止损步骤处理。',
    },
    {
      id: 'pii-2',
      title: '把对应规则改成「直接拦住」',
      detail: '在「发送内容」规则里，将个人信息或公司内网地址改为拦截模式，避免再次误发。',
    },
    {
      id: 'pii-3',
      title: '用本地检查去掉敏感行后再继续提问',
      detail: '保留报错码和出错位置，AI 依然能帮你解决问题。',
    },
  ],
};

export function LeakRemediationModal({
  open,
  onClose,
  onOpenTextChecker,
  onOpenScenario,
  onOpenTab,
}: LeakRemediationModalProps) {
  const [kind, setKind] = useState<RemediationKind>('secret');
  const [checkedIds, setCheckedIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, open]);

  if (!open) return null;

  const steps = SCENARIO_STEPS[kind];
  const toggleStep = (id: string) =>
    setCheckedIds((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <div
      className="dt-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="怀疑刚才误发了？核实与补救"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="dt-modal is-lg ps-scope-modal">
        <div className="dt-modal-head">
          <div className="ps-card-head-left">
            <LifeBuoy size={16} aria-hidden="true" />
            <span className="ps-card-title">怀疑刚才误发了？先按这几步止损</span>
          </div>
          <button
            type="button"
            className="dt-btn-ghost dt-btn-icon"
            aria-label="关闭"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>

        <div className="dt-modal-body ps-scope-modal-body">
          <div className="ps-inline-feedback is-info" role="note">
            <ShieldAlert size={14} aria-hidden="true" />
            <span>
              <strong>不要把真实密钥粘贴到这里核对。</strong>勾选进度仅留在当前窗口内存中，不上传、不记录任何原文。
            </span>
          </div>

          <div className="dt-segmented" role="tablist" aria-label="选择误发类型">
            <button
              type="button"
              role="tab"
              aria-selected={kind === 'secret'}
              className={`dt-seg-btn${kind === 'secret' ? ' is-active' : ''}`}
              onClick={() => setKind('secret')}
            >
              密钥 / 密码 / 私钥
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={kind === 'code'}
              className={`dt-seg-btn${kind === 'code' ? ' is-active' : ''}`}
              onClick={() => setKind('code')}
            >
              源码 / 内部文档
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={kind === 'pii'}
              className={`dt-seg-btn${kind === 'pii' ? ' is-active' : ''}`}
              onClick={() => setKind('pii')}
            >
              个人信息 / 内网地址
            </button>
          </div>

          {kind === 'secret' && (
            <div className="ps-inline-feedback is-risk" role="alert">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>
                <strong>删除聊天记录无法让已泄露的密钥失效。</strong>请优先在签发平台吊销并更换新密钥。
              </span>
            </div>
          )}

          <div className="ps-file-list">
            {steps.map((step, idx) => {
              const done = Boolean(checkedIds[step.id]);
              return (
                <label
                  key={step.id}
                  className="ps-detail-card"
                  style={{ cursor: 'pointer', display: 'flex', flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}
                >
                  <input
                    type="checkbox"
                    className="dt-checkbox"
                    checked={done}
                    onChange={() => toggleStep(step.id)}
                    style={{ marginTop: 3 }}
                  />
                  <div className="dt-row-info" style={{ flex: 1 }}>
                    <span
                      className="dt-row-label"
                      style={{
                        textDecoration: done ? 'line-through' : undefined,
                        opacity: done ? 0.65 : 1,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      {done ? <CheckCircle2 size={13} aria-hidden="true" /> : kind === 'secret' && idx === 0 ? <KeyRound size={13} aria-hidden="true" /> : null}
                      <span>{idx + 1}. {step.title}</span>
                    </span>
                    <span className="dt-row-desc">{step.detail}</span>
                  </div>
                </label>
              );
            })}
          </div>

          <div className="ps-card-head" style={{ paddingTop: 4 }}>
            <span className="ps-card-meta">处理完成后，可以直接回到刚才的工作或检查对应设置：</span>
            <div className="ps-btn-row" style={{ flexWrap: 'wrap' }}>
              <button
                type="button"
                className="dt-btn"
                onClick={() => {
                  onClose();
                  onOpenTextChecker();
                }}
              >
                <span>检查一段文字</span>
                <ArrowRight size={12} />
              </button>
              {kind === 'secret' && (
                <button
                  type="button"
                  className="dt-btn"
                  onClick={() => {
                    onClose();
                    onOpenScenario('files');
                  }}
                >
                  去检查项目文件
                </button>
              )}
              {kind === 'code' && (
                <button
                  type="button"
                  className="dt-btn"
                  onClick={() => {
                    onClose();
                    onOpenScenario('telemetry');
                  }}
                >
                  去查看数据上报
                </button>
              )}
              <button
                type="button"
                className="dt-btn-primary"
                onClick={() => {
                  onClose();
                  onOpenTab('redact');
                }}
              >
                去检查发送规则
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
