import { useEffect, useState } from 'react';
import {
  Activity,
  ChevronRight,
  Home,
  Keyboard,
  Puzzle,
  Settings,
  ShieldCheck,
  Sparkles,
  SunMoon,
  Users,
  X,
} from 'lucide-react';
import type { Page } from '../../types/navigation';
import { SongsongMascot } from '../mascot/SongsongMascot';
import './SongsongGuideModal.css';

export const GUIDE_SEEN_KEY = 'songsong.guide.seen.v1';

export type GuideMode = 'onboarding' | 'manual';

interface SongsongGuideModalProps {
  open: boolean;
  mode: GuideMode;
  onClose: () => void;
  onNavigate: (page: Page) => void;
}

const ONBOARDING_STEPS = [
  {
    step: 1,
    badge: '第 1 步 · 管账号',
    title: '所有 AI 账号放一处，还能配自定义供应商',
    desc: '点左侧「账号库」就能秒切 Codex、Claude、Cursor 等 23 个平台。平时只展示 7 个主力，冷门折叠在「更多平台」里不碍眼；Codex 里直接可填你自己的 API 供应商。',
    icon: <Users size={18} />,
    actionLabel: '去看看账号库',
    targetPage: 'overview' as Page,
  },
  {
    step: 2,
    badge: '第 2 步 · 守隐私',
    title: '点一下关掉数据收集，绝不乱改电脑硬件',
    desc: '「隐私防护」用 6 项体检帮你盯住出口 IP、软件追踪编号、暴露的用户名路径和偷看内网的命令。我们只改软件自己的配置并自动备份，绝不碰系统注册表和物理网卡 MAC。',
    icon: <ShieldCheck size={18} />,
    actionLabel: '去隐私防护',
    targetPage: 'privacy-shield' as Page,
  },
  {
    step: 3,
    badge: '第 3 步 · 看图表与换天光',
    title: '用图表一眼看懂画像，随时间自动换护眼主题',
    desc: '「画像与用量」用雷达图、环图和趋势图给你看每个 Agent 和账号的状态。右上角点「四季 · 昼夜」可以随心切换春夏秋冬和护眼静夜，点松松还能领大白话小贴士。',
    icon: <Activity size={18} />,
    actionLabel: '去看看画像图表',
    targetPage: 'usage-forecast' as Page,
  },
];

const MANUAL_MODULES: Array<{
  page: Page;
  title: string;
  plain: string;
  icon: React.ReactNode;
}> = [
  {
    page: 'dashboard',
    title: '工作台',
    plain: '首页一览：隐私打分、3 个一键快捷按钮、主力平台入口。',
    icon: <Home size={15} />,
  },
  {
    page: 'overview',
    title: '账号库',
    plain: '切换各个 AI 平台账号；Codex 里自带「自定义供应商」配置。',
    icon: <Users size={15} />,
  },
  {
    page: 'privacy-shield',
    title: '隐私防护',
    plain: '改出口代理、测 IP、关官方数据收集、换追踪编号、建洁净目录。',
    icon: <ShieldCheck size={15} />,
  },
  {
    page: 'usage-forecast',
    title: '画像与用量',
    plain: '用图表刻画每个 Agent 和账号的配额余量、活跃趋势与健康标签。',
    icon: <Activity size={15} />,
  },
  {
    page: 'extensions-hub',
    title: '技能与 MCP',
    plain: '统一开关不同 AI 客户端里装的小工具（MCP）和技能包（Skills）。',
    icon: <Puzzle size={15} />,
  },
  {
    page: 'settings',
    title: '设置',
    plain: '只需填找不到的软件路径、切中英文、或者导出 JSON 配置备份。',
    icon: <Settings size={15} />,
  },
];

export function SongsongGuideModal({
  open,
  mode,
  onClose,
  onNavigate,
}: SongsongGuideModalProps) {
  const [stepIdx, setStepIdx] = useState(0);

  useEffect(() => {
    if (open) setStepIdx(0);
  }, [open, mode]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleFinish();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const handleFinish = () => {
    try {
      window.localStorage.setItem(GUIDE_SEEN_KEY, '1');
    } catch {}
    onClose();
  };

  const current = ONBOARDING_STEPS[stepIdx];

  return (
    <div
      className="ss-guide-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleFinish();
      }}
    >
      <div
        className={`ss-guide-dialog${mode === 'manual' ? ' is-manual' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'onboarding' ? '松松三步新手引导' : '松松使用指南'}
      >
        <div className="ss-guide-head">
          <div className="ss-guide-head-left">
            <Sparkles size={15} aria-hidden="true" />
            <span>{mode === 'onboarding' ? '欢迎来到松松工作台（30 秒上手）' : '一页式大白话使用指南'}</span>
          </div>
          <button
            type="button"
            className="ss-guide-close"
            onClick={handleFinish}
            aria-label="关闭"
          >
            <X size={15} />
          </button>
        </div>

        {mode === 'onboarding' ? (
          <div className="ss-guide-onboard-body">
            <div className="ss-guide-mascot-row">
              <SongsongMascot
                variant="workbench"
                size={68}
                statusHint={current.badge}
              />
            </div>

            <div className="ss-guide-step-card">
              <div className="ss-guide-step-title">
                <span className="ss-guide-step-icon">{current.icon}</span>
                <span>{current.title}</span>
              </div>
              <p className="ss-guide-step-desc">{current.desc}</p>
              <button
                type="button"
                className="dt-btn-ghost"
                onClick={() => {
                  onNavigate(current.targetPage);
                  handleFinish();
                }}
              >
                <span>{current.actionLabel}</span>
                <ChevronRight size={13} />
              </button>
            </div>

            <div className="ss-guide-dots" aria-label="步骤进度">
              {ONBOARDING_STEPS.map((s, idx) => (
                <button
                  key={s.step}
                  type="button"
                  className={`ss-guide-dot${idx === stepIdx ? ' is-active' : ''}`}
                  aria-label={`第 ${s.step} 步`}
                  onClick={() => setStepIdx(idx)}
                />
              ))}
            </div>

            <div className="ss-guide-foot">
              <button type="button" className="dt-btn-ghost" onClick={handleFinish}>
                跳过引导
              </button>
              <div className="ss-guide-foot-right">
                {stepIdx > 0 && (
                  <button
                    type="button"
                    className="dt-btn"
                    onClick={() => setStepIdx((i) => i - 1)}
                  >
                    上一步
                  </button>
                )}
                {stepIdx < ONBOARDING_STEPS.length - 1 ? (
                  <button
                    type="button"
                    className="dt-btn-primary"
                    onClick={() => setStepIdx((i) => i + 1)}
                  >
                    下一步
                  </button>
                ) : (
                  <button
                    type="button"
                    className="dt-btn-primary"
                    onClick={handleFinish}
                  >
                    开始使用
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="ss-guide-manual-body">
            <div className="ss-guide-manual-grid">
              {MANUAL_MODULES.map((m) => (
                <button
                  key={m.page}
                  type="button"
                  className="ss-guide-manual-item"
                  onClick={() => {
                    onNavigate(m.page);
                    onClose();
                  }}
                >
                  <div className="ss-guide-manual-title">
                    <span className="ss-guide-step-icon">{m.icon}</span>
                    <strong>{m.title}</strong>
                    <ChevronRight size={13} className="ss-guide-arrow" />
                  </div>
                  <span className="ss-guide-manual-desc">{m.plain}</span>
                </button>
              ))}
            </div>

            <div className="ss-guide-shortcuts">
              <div className="ss-guide-subhead">
                <Keyboard size={13} />
                <span>常用小窍门</span>
              </div>
              <div className="ss-guide-chip-grid">
                <div className="ss-guide-tip-chip">
                  <kbd className="ss-kbd">Ctrl K</kbd>
                  <span>1 秒搜索并跳转任意平台或功能</span>
                </div>
                <div className="ss-guide-tip-chip">
                  <SunMoon size={13} />
                  <span>右键点右上角「四季 · 昼夜」直接切换下一时段</span>
                </div>
                <div className="ss-guide-tip-chip">
                  <Sparkles size={13} />
                  <span>点左下角或首页的松松，随机领一条大白话贴士</span>
                </div>
                <div className="ss-guide-tip-chip">
                  <ShieldCheck size={13} />
                  <span>安全承诺：绝不篡改系统注册表 MachineGuid 和物理 MAC</span>
                </div>
              </div>
            </div>

            <div className="ss-guide-foot">
              <span className="ss-guide-foot-note">随时点击右上角「?」可再次打开本说明书</span>
              <button type="button" className="dt-btn-primary" onClick={onClose}>
                知道了
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
