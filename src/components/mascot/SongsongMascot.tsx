import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Heart, Lightbulb, Volume2, VolumeX } from 'lucide-react';
import {
  getMascotBusyText,
  getMascotQuiet,
  setMascotQuiet,
  subscribeMascot,
  type MascotEvent,
} from './mascotStore';
import {
  RIG_CLIPS,
  registerSquirrelPlayer,
  type RigClipName,
  type SquirrelPlayerElement,
} from './squirrelPlayer';
import './SongsongMascot.css';

const USAGE_TIPS = [
  '小技巧：在左侧树上把任意平台拖进「主力 Agent」，它就变成主力啦～',
  '小技巧：按 Ctrl+K 可以 1 秒直达任意平台、隐私项或设置。',
  '小技巧：点进「账号库」同一页就能切账号、配 DeepSeek 或本地 Ollama。',
  '小技巧：「隐私防护」支持全局共用代理，也能点单个 Agent 改专属开关。',
  '小技巧：「画像用量」点左侧 Agent 展开账号，还能看单个账号的 4 张图表哦。',
  '小技巧：「技能MCP」旁边的小数字会告诉你每个 Agent 到底装齐没。',
  '小技巧：右键点右上角「四季 · 昼夜」，不用打开面板就能直接换时段！',
  '小技巧：我们绝不乱改系统注册表 MachineGuid 和物理网卡 MAC，放心用。',
  '小技巧：换电脑前去「设置」点一下「导出配置」，就能存成 JSON 备份。',
  '小技巧：不确定某个词是什么意思？点旁边的「?」就有大白话解释。',
];

const WARM_LINES = [
  '嗨，我在这儿陪着你呢，慢慢来不着急～',
  '今天也很认真呀，记得喝口水歇一歇眼睛。',
  '不管任务多复杂，我先给你摇摇尾巴加个油！',
  '你的隐私小秘密，我都帮你仔仔细细盯紧啦。',
  '累了就换个「春日晨光」或「冬日静夜」，对眼睛温柔点。',
  '你专心创作和写代码，琐碎账号切换交给我就好。',
  '今天也要顺顺利利、开开心心的呀！',
  '随时点我聊聊，我脑袋里还攒着好多小技巧呢～',
];

const WORKBENCH_IDLE_POOL: Array<[RigClipName, number]> = [
  ['tail', 4],
  ['blink', 3],
  ['nod', 3],
  ['attention', 2],
  ['tap', 1],
];

const RAIL_IDLE_POOL: Array<[RigClipName, number]> = [
  ['nod', 3],
  ['blink', 3],
  ['tail', 3],
  ['attention', 1],
];

const CLICK_CLIPS: readonly RigClipName[] = ['tap', 'attention', 'tail', 'nod'];
const CHAR_POP_MS = 130;

function computeSpeechTiming(text: string) {
  const chars = Array.from(text);
  const stepMs =
    chars.length > 1
      ? Math.min(82, Math.max(42, Math.floor((1450 - CHAR_POP_MS) / (chars.length - 1))))
      : 82;
  const speakMs = Math.max(480, Math.max(0, chars.length - 1) * stepMs + CHAR_POP_MS);
  return { chars, stepMs, speakMs };
}

function isEditableFocused(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    (el as HTMLElement).isContentEditable
  );
}

interface SongsongMascotProps {
  variant: 'rail' | 'workbench';
  size?: number;
  statusHint?: string;
  onClickAction?: () => void;
}

export function SongsongMascot({
  variant,
  size,
  statusHint,
  onClickAction,
}: SongsongMascotProps) {
  const stageHostRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<SquirrelPlayerElement | null>(null);

  const [bubbleText, setBubbleText] = useState<string>(() =>
    variant === 'workbench' ? statusHint || WARM_LINES[0] : '',
  );
  const [bubbleVisible, setBubbleVisible] = useState<boolean>(variant === 'workbench');
  const [speechSeq, setSpeechSeq] = useState(0);
  const [quiet, setQuiet] = useState<boolean>(getMascotQuiet);
  const [isBusy, setIsBusy] = useState<boolean>(() => Boolean(getMascotBusyText()));

  const timersRef = useRef<{
    action?: number;
    chat?: number;
    speak?: number;
    bubble?: number;
    greet?: number;
  }>({});
  const quietUntilRef = useRef(0);
  const recentLinesRef = useRef<string[]>([]);
  const quietRef = useRef(quiet);
  const busyRef = useRef(isBusy);
  const greetedRef = useRef(false);

  quietRef.current = quiet;
  busyRef.current = isBusy;

  const clearTimer = useCallback(
    (key: 'action' | 'chat' | 'speak' | 'bubble' | 'greet') => {
      const id = timersRef.current[key];
      if (id !== undefined) {
        window.clearTimeout(id);
        timersRef.current[key] = undefined;
      }
    },
    [],
  );

  const speak = useCallback(
    (text: string, opts?: { autoHideMs?: number }) => {
      if (!text) return;
      clearTimer('speak');
      clearTimer('bubble');
      const { speakMs } = computeSpeechTiming(text);
      setBubbleText(text);
      setBubbleVisible(true);
      setSpeechSeq((s) => s + 1);
      recentLinesRef.current = [...recentLinesRef.current, text].slice(-4);
      playerRef.current?.setSpeaking(true);
      timersRef.current.speak = window.setTimeout(() => {
        playerRef.current?.setSpeaking(false);
      }, speakMs);
      if (variant === 'rail' || opts?.autoHideMs) {
        const hold = opts?.autoHideMs ?? speakMs + 3000;
        timersRef.current.bubble = window.setTimeout(() => {
          if (variant === 'rail') setBubbleVisible(false);
        }, hold);
      }
    },
    [clearTimer, variant],
  );

  const pickLine = useCallback((mode: 'tip' | 'warm' | 'mix'): string => {
    const useWarm = mode === 'warm' || (mode === 'mix' && Math.random() < 0.35);
    const pool = useWarm ? WARM_LINES : USAGE_TIPS;
    const candidates = pool.filter((line) => !recentLinesRef.current.includes(line));
    const list = candidates.length > 0 ? candidates : pool;
    return list[Math.floor(Math.random() * list.length)];
  }, []);

  const scheduleIdleAction = useCallback(
    (delayMs?: number) => {
      clearTimer('action');
      if (quietRef.current) return;
      const baseWait =
        variant === 'workbench'
          ? Math.round(5500 + Math.random() * 5000)
          : Math.round(14000 + Math.random() * 10000);
      const wait = delayMs ?? baseWait;
      timersRef.current.action = window.setTimeout(() => {
        if (
          quietRef.current ||
          busyRef.current ||
          document.hidden ||
          isEditableFocused() ||
          Date.now() < quietUntilRef.current
        ) {
          scheduleIdleAction(4500);
          return;
        }
        const pool = variant === 'workbench' ? WORKBENCH_IDLE_POOL : RAIL_IDLE_POOL;
        const total = pool.reduce((s, [, w]) => s + w, 0);
        let roll = Math.random() * total;
        const picked = pool.find(([, w]) => (roll -= w) < 0)?.[0] ?? 'nod';
        playerRef.current?.playClip(picked);
        const nextWait =
          RIG_CLIPS[picked].duration +
          (variant === 'workbench'
            ? Math.round(5500 + Math.random() * 5000)
            : Math.round(14000 + Math.random() * 10000));
        scheduleIdleAction(nextWait);
      }, wait);
    },
    [clearTimer, variant],
  );

  const scheduleSpontaneousChat = useCallback(
    (delayMs?: number) => {
      if (variant !== 'workbench') return;
      clearTimer('chat');
      if (quietRef.current) return;
      const wait = delayMs ?? Math.round(18000 + Math.random() * 12000);
      timersRef.current.chat = window.setTimeout(() => {
        if (
          quietRef.current ||
          busyRef.current ||
          document.hidden ||
          isEditableFocused() ||
          Date.now() < quietUntilRef.current
        ) {
          scheduleSpontaneousChat(8000);
          return;
        }
        const line = pickLine('mix');
        playerRef.current?.playClip(Math.random() < 0.5 ? 'nod' : 'tail');
        speak(line);
        scheduleSpontaneousChat();
      }, wait);
    },
    [clearTimer, pickLine, speak, variant],
  );

  // Mount <squirrel-player> Web Component once.
  useEffect(() => {
    registerSquirrelPlayer();
    const host = stageHostRef.current;
    if (!host) return;
    const el = document.createElement('squirrel-player') as SquirrelPlayerElement;
    el.setAttribute('aria-hidden', 'true');
    el.style.width = '100%';
    el.style.height = '100%';
    host.innerHTML = '';
    host.appendChild(el);
    playerRef.current = el;

    if (getMascotBusyText()) {
      el.setBaseState('busy');
    } else {
      el.setBaseState('idle');
    }

    if (variant === 'workbench' && !greetedRef.current && !quietRef.current) {
      greetedRef.current = true;
      timersRef.current.greet = window.setTimeout(() => {
        if (quietRef.current || busyRef.current || document.hidden) return;
        playerRef.current?.playClip('tap');
        speak(statusHint || WARM_LINES[0]);
      }, 900);
    }

    scheduleIdleAction(variant === 'workbench' ? 6000 : 12000);
    scheduleSpontaneousChat(20000);

    return () => {
      clearTimer('action');
      clearTimer('chat');
      clearTimer('speak');
      clearTimer('bubble');
      clearTimer('greet');
      host.innerHTML = '';
      playerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variant]);

  // Pause spontaneous actions briefly when user is actively typing/clicking.
  useEffect(() => {
    const onActivity = () => {
      quietUntilRef.current = Date.now() + 3500;
    };
    const onVisibility = () => {
      playerRef.current?.setPaused(document.hidden);
    };
    window.addEventListener('keydown', onActivity, { passive: true });
    window.addEventListener('pointerdown', onActivity, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('keydown', onActivity);
      window.removeEventListener('pointerdown', onActivity);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Subscribe to global mascot event bus.
  useEffect(() => {
    return subscribeMascot((event: MascotEvent) => {
      const player = playerRef.current;
      if (event.type === 'quiet') {
        setQuiet(event.quiet);
        if (event.quiet) {
          clearTimer('action');
          clearTimer('chat');
          if (variant === 'rail') setBubbleVisible(false);
        } else {
          scheduleIdleAction(4000);
          scheduleSpontaneousChat(16000);
        }
        return;
      }
      if (event.type === 'busy') {
        setIsBusy(true);
        player?.setBaseState('busy');
        if (event.text) speak(event.text);
        return;
      }
      if (event.type === 'idle') {
        setIsBusy(false);
        player?.setBaseState('idle');
        return;
      }
      if (event.type === 'feedback') {
        setIsBusy(false);
        player?.setBaseState('idle');
        player?.playClip(event.action);
        speak(event.text);
        scheduleIdleAction(7000);
        return;
      }
      if (event.type === 'say') {
        if (event.action) player?.playClip(event.action);
        speak(event.text);
      }
    });
  }, [clearTimer, scheduleIdleAction, scheduleSpontaneousChat, speak, variant]);

  const handleInteract = (mode: 'tip' | 'warm' | 'mix') => {
    quietUntilRef.current = Date.now() + 3500;
    const clip: RigClipName =
      mode === 'warm'
        ? Math.random() < 0.5 ? 'nod' : 'tail'
        : mode === 'tip'
          ? 'tap'
          : CLICK_CLIPS[Math.floor(Math.random() * CLICK_CLIPS.length)];
    playerRef.current?.playClip(clip);
    speak(pickLine(mode));
    scheduleIdleAction(variant === 'workbench' ? 7000 : 14000);
    scheduleSpontaneousChat(22000);
    onClickAction?.();
  };

  const handleToggleQuiet = (e: React.MouseEvent) => {
    e.stopPropagation();
    setMascotQuiet(!quiet);
  };

  const timing = useMemo(() => computeSpeechTiming(bubbleText), [bubbleText]);
  const px = size ?? (variant === 'rail' ? 50 : 128);

  const renderedChars = (
    <span key={speechSeq} className="ss-char-stream">
      {timing.chars.map((ch, idx) => (
        <span
          key={`${speechSeq}-${idx}`}
          className="ss-char"
          style={{ animationDelay: `${idx * timing.stepMs}ms` }}
        >
          {ch === ' ' ? '\u00A0' : ch}
        </span>
      ))}
    </span>
  );

  if (variant === 'rail') {
    return (
      <div className={`ss-mascot ss-mascot-rail${isBusy ? ' is-busy' : ''}`}>
        <button
          type="button"
          className="ss-mascot-btn"
          style={{ width: px, height: px }}
          onClick={() => handleInteract('mix')}
          title={quiet ? '松松（安静模式）· 点击领小技巧' : '松松助手 · 点击聊一句或领小技巧'}
          aria-label="松松助手"
        >
          <div ref={stageHostRef} className="ss-mascot-stage" />
          {isBusy && <span className="ss-mascot-busy-dot" aria-hidden="true" />}
        </button>

        {bubbleVisible && bubbleText && (
          <div className="ss-mascot-popover" role="status" aria-live="polite">
            <span className="ss-mascot-bubble-text">{renderedChars}</span>
            <button
              type="button"
              className="ss-mascot-mute-mini"
              onClick={handleToggleQuiet}
              title={quiet ? '开启自动互动' : '切换安静模式'}
              aria-label={quiet ? '开启自动互动' : '切换安静模式'}
            >
              {quiet ? <VolumeX size={11} /> : <Volume2 size={11} />}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={`ss-mascot ss-mascot-workbench${isBusy ? ' is-busy' : ''}`}>
      <button
        type="button"
        className="ss-mascot-wb-avatar"
        style={{ width: px, height: px }}
        onClick={() => handleInteract('mix')}
        title="点松松聊一句，每次都有小技巧或暖心话～"
        aria-label="点击和松松聊天"
      >
        <div ref={stageHostRef} className="ss-mascot-stage" />
      </button>

      <div className="ss-mascot-wb-chat">
        <div className="ss-wb-bubble" role="status" aria-live="polite">
          {renderedChars}
        </div>
        <div className="ss-wb-chip-row">
          <button
            type="button"
            className="ss-mascot-chip-btn"
            onClick={() => handleInteract('tip')}
          >
            <Lightbulb size={12} aria-hidden="true" />
            <span>小技巧</span>
          </button>
          <button
            type="button"
            className="ss-mascot-chip-btn"
            onClick={() => handleInteract('warm')}
          >
            <Heart size={12} aria-hidden="true" />
            <span>暖心话</span>
          </button>
          <button
            type="button"
            className="ss-mascot-chip-btn"
            onClick={handleToggleQuiet}
            title={quiet ? '开启松松自由互动' : '安静模式（仅保留点击与体检回应）'}
          >
            {quiet ? <VolumeX size={12} /> : <Volume2 size={12} />}
            <span>{quiet ? '安静中' : '互动中'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
