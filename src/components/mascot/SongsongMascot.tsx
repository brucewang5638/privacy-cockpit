import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { emit, listen } from '@tauri-apps/api/event';
import { Volume2, VolumeX } from 'lucide-react';
import type { Page } from '../../types/navigation';
import { getAmbientState } from '../../services/songsongAmbient';
import { isTauriRuntime } from '../../services/privacyShieldService';
import {
  buildMascotGreeting,
  getMascotContextActions,
  getMascotPageTip,
  type MascotQuickActionId,
} from './mascotContext';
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

const HOVER_COOLDOWN_MS = 2500;
const HOVER_CLIPS: readonly RigClipName[] = ['tail', 'nod'];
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

interface SongsongMascotProps {
  variant: 'topbar' | 'workbench' | 'perch-popover';
  page?: Page;
  size?: number;
  statusHint?: string;
  anchorRightPx?: number;
  onQuickAction?: (actionId: MascotQuickActionId) => void;
  onClickAction?: () => void;
}

export function SongsongMascot({
  variant,
  page,
  size,
  statusHint,
  anchorRightPx = 250,
  onQuickAction,
  onClickAction,
}: SongsongMascotProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const stageHostRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<SquirrelPlayerElement | null>(null);

  const [bubbleText, setBubbleText] = useState<string>(() =>
    variant === 'workbench' ? statusHint || '' : getMascotBusyText() || '',
  );
  const [bubbleVisible, setBubbleVisible] = useState<boolean>(
    variant === 'workbench' ? Boolean(statusHint) : false,
  );
  const [showActions, setShowActions] = useState<boolean>(variant === 'workbench');
  const [speechSeq, setSpeechSeq] = useState(0);
  const [quiet, setQuiet] = useState<boolean>(getMascotQuiet);
  const [isBusy, setIsBusy] = useState<boolean>(() => Boolean(getMascotBusyText()));

  const timersRef = useRef<{
    speak?: number;
    bubble?: number;
    pause?: number;
  }>({});
  const hoverCooldownRef = useRef(0);
  const recentLinesRef = useRef<string[]>([]);
  const quietRef = useRef(quiet);
  const busyRef = useRef(isBusy);
  const bubbleVisibleRef = useRef(bubbleVisible);
  const pageRef = useRef(page);

  quietRef.current = quiet;
  busyRef.current = isBusy;
  bubbleVisibleRef.current = bubbleVisible;
  pageRef.current = page;

  const isOverlay = variant === 'topbar' || variant === 'perch-popover';

  const clearTimer = useCallback((key: 'speak' | 'bubble' | 'pause') => {
    const id = timersRef.current[key];
    if (id !== undefined) {
      window.clearTimeout(id);
      timersRef.current[key] = undefined;
    }
  }, []);

  const schedulePauseWhenDone = useCallback(
    (delayMs: number) => {
      clearTimer('pause');
      timersRef.current.pause = window.setTimeout(() => {
        if (!busyRef.current) {
          playerRef.current?.setPaused(true);
        }
      }, delayMs);
    },
    [clearTimer],
  );

  const forwardPerchCommand = useCallback(
    (payload: { type: 'busy' | 'feedback' | 'idle' | 'say'; action?: RigClipName; speakMs?: number }) => {
      if (variant !== 'perch-popover' || !isTauriRuntime()) return;
      void emit('mascot-perch:command', payload).catch(() => {});
    },
    [variant],
  );

  const speak = useCallback(
    (
      text: string,
      opts?: { autoHideMs?: number; playClip?: RigClipName; withActions?: boolean; syncPerch?: boolean },
    ) => {
      if (!text) return;
      clearTimer('speak');
      clearTimer('bubble');
      const { speakMs } = computeSpeechTiming(text);
      const player = playerRef.current;

      setBubbleText(text);
      setBubbleVisible(true);
      setShowActions(Boolean(opts?.withActions));
      setSpeechSeq((s) => s + 1);
      recentLinesRef.current = [...recentLinesRef.current, text].slice(-4);

      if (player) {
        player.setPaused(false);
        if (opts?.playClip) {
          player.playClip(opts.playClip);
        }
        player.setSpeaking(true);
      }

      if (opts?.syncPerch !== false) {
        forwardPerchCommand({
          type: 'say',
          action: opts?.playClip ?? 'tap',
          speakMs,
        });
      }

      const clipMs = opts?.playClip ? RIG_CLIPS[opts.playClip].duration : 0;
      timersRef.current.speak = window.setTimeout(() => {
        playerRef.current?.setSpeaking(false);
      }, speakMs);

      if (!busyRef.current) {
        schedulePauseWhenDone(Math.max(speakMs, clipMs) + 120);
      }

      if (isOverlay || opts?.autoHideMs) {
        const hold = opts?.autoHideMs ?? (opts?.withActions ? speakMs + 6000 : speakMs + 3200);
        timersRef.current.bubble = window.setTimeout(() => {
          if (isOverlay && !busyRef.current) {
            setBubbleVisible(false);
          }
        }, hold);
      }
    },
    [clearTimer, forwardPerchCommand, isOverlay, schedulePauseWhenDone],
  );

  const greetAndShowCard = useCallback(
    (opts?: { fromPerch?: boolean }) => {
      const greeting = buildMascotGreeting(getAmbientState().periodLabel, pageRef.current);
      if (isOverlay && bubbleVisibleRef.current && !opts?.fromPerch) {
        const tip = getMascotPageTip(pageRef.current, recentLinesRef.current);
        const clip = HOVER_CLIPS[Math.floor(Math.random() * HOVER_CLIPS.length)];
        speak(tip, { playClip: clip, withActions: true, syncPerch: !opts?.fromPerch });
      } else if (isOverlay && bubbleVisibleRef.current && opts?.fromPerch) {
        const tip = getMascotPageTip(pageRef.current, recentLinesRef.current);
        speak(tip, { playClip: 'nod', withActions: true, syncPerch: false });
      } else {
        speak(greeting, { playClip: 'tap', withActions: true, syncPerch: !opts?.fromPerch });
      }
      onClickAction?.();
    },
    [isOverlay, onClickAction, speak],
  );

  // Keep workbench bubble synced with live statusHint while idle.
  useEffect(() => {
    if (variant !== 'workbench' || !statusHint || busyRef.current) return;
    setBubbleText(statusHint);
    setBubbleVisible(true);
    setShowActions(true);
  }, [statusHint, variant]);

  // Mount <squirrel-player> Web Component for non-popover variants, paused/still by default.
  useEffect(() => {
    if (variant === 'perch-popover') return;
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

    if (getMascotBusyText() && !quietRef.current) {
      el.setBaseState('busy');
      el.setPaused(false);
    } else {
      el.setBaseState('idle');
      el.setPaused(true);
    }

    const onVisibility = () => {
      if (document.hidden) {
        playerRef.current?.setPaused(true);
      } else if (!quietRef.current && busyRef.current) {
        playerRef.current?.setPaused(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      clearTimer('speak');
      clearTimer('bubble');
      clearTimer('pause');
      host.innerHTML = '';
      playerRef.current = null;
    };
  }, [clearTimer, variant]);

  // Listen for clicks originating from the perched transparent window.
  useEffect(() => {
    if (variant !== 'perch-popover' || !isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen('mascot-perch:clicked', () => {
      greetAndShowCard({ fromPerch: true });
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [greetAndShowCard, variant]);

  // Dismiss overlay popover on outside click or Escape.
  useEffect(() => {
    if (!isOverlay || !bubbleVisible) return;
    const onPointerDown = (e: PointerEvent) => {
      if (hostRef.current && !hostRef.current.contains(e.target as Node)) {
        setBubbleVisible(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setBubbleVisible(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [bubbleVisible, isOverlay]);

  // Subscribe to global mascot event bus.
  useEffect(() => {
    return subscribeMascot((event: MascotEvent) => {
      const player = playerRef.current;
      if (event.type === 'quiet') {
        quietRef.current = event.quiet;
        setQuiet(event.quiet);
        if (event.quiet && isOverlay) setBubbleVisible(false);
        if (!event.quiet) return;
      }
      if (event.type === 'perch') {
        return;
      }
      // 安静模式只在主动点击时播放。工作台、顶栏和独立窗口共用此判断。
      if (quietRef.current) {
        setIsBusy(false);
        busyRef.current = false;
        player?.setBaseState('idle');
        player?.setSpeaking(false);
        player?.setPaused(true);
        forwardPerchCommand({ type: 'idle' });
        return;
      }
      if (event.type === 'busy') {
        setIsBusy(true);
        busyRef.current = true;
        clearTimer('pause');
        player?.setPaused(false);
        player?.setBaseState('busy');
        const speakMs = event.text ? computeSpeechTiming(event.text).speakMs : 0;
        forwardPerchCommand({ type: 'busy', speakMs });
        if (event.text) speak(event.text, { withActions: false, syncPerch: false });
        return;
      }
      if (event.type === 'idle') {
        setIsBusy(false);
        busyRef.current = false;
        player?.setBaseState('idle');
        player?.setSpeaking(false);
        player?.setPaused(true);
        forwardPerchCommand({ type: 'idle' });
        if (isOverlay) {
          setBubbleVisible(false);
        }
        return;
      }
      if (event.type === 'feedback') {
        setIsBusy(false);
        busyRef.current = false;
        player?.setBaseState('idle');
        const speakMs = computeSpeechTiming(event.text).speakMs;
        forwardPerchCommand({ type: 'feedback', action: event.action, speakMs });
        speak(event.text, { playClip: event.action, withActions: false, syncPerch: false });
        return;
      }
      if (event.type === 'say') {
        const speakMs = computeSpeechTiming(event.text).speakMs;
        forwardPerchCommand({ type: 'say', action: event.action ?? 'tap', speakMs });
        speak(event.text, { playClip: event.action ?? 'tap', withActions: false, syncPerch: false });
      }
    });
  }, [clearTimer, forwardPerchCommand, isOverlay, speak, variant]);

  const handleMouseEnter = () => {
    if (quietRef.current || variant === 'perch-popover' || busyRef.current) return;
    const now = Date.now();
    if (now < hoverCooldownRef.current) return;
    hoverCooldownRef.current = now + HOVER_COOLDOWN_MS;
    const player = playerRef.current;
    if (!player) return;
    const clip = HOVER_CLIPS[Math.floor(Math.random() * HOVER_CLIPS.length)];
    player.setPaused(false);
    player.playClip(clip);
    schedulePauseWhenDone(RIG_CLIPS[clip].duration + 120);
  };

  const handleToggleQuiet = (e: React.MouseEvent) => {
    e.stopPropagation();
    setMascotQuiet(!quiet);
  };

  const handleQuickAction = (actionId: MascotQuickActionId) => {
    if (isOverlay) setBubbleVisible(false);
    onQuickAction?.(actionId);
  };

  const actions = useMemo(() => getMascotContextActions(page), [page]);
  const timing = useMemo(() => computeSpeechTiming(bubbleText), [bubbleText]);
  const px = size ?? (variant === 'topbar' ? 56 : 136);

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

  if (variant === 'perch-popover') {
    if (!bubbleVisible || !bubbleText) return null;
    const rightPx = Math.max(16, Math.round(anchorRightPx - 140));
    return (
      <div
        ref={hostRef}
        className="ss-mascot-perch-popover"
        style={{ right: rightPx }}
        role="status"
        aria-live="polite"
      >
        <div className="ss-mascot-popover-head">
          <span className="ss-mascot-bubble-text">{renderedChars}</span>
          <button
            type="button"
            className="ss-mascot-mute-mini"
            onClick={handleToggleQuiet}
            title={quiet ? '开启操作自动提示' : '切换安静模式（仅点击回应）'}
            aria-label={quiet ? '开启操作自动提示' : '切换安静模式'}
          >
            {quiet ? <VolumeX size={11} /> : <Volume2 size={11} />}
          </button>
        </div>
        {showActions && actions.length > 0 && (
          <div className="ss-wb-chip-row">
            {actions.map((act) => (
              <button
                key={act.id}
                type="button"
                className="ss-mascot-chip-btn"
                onClick={() => handleQuickAction(act.id)}
              >
                {act.label}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (variant === 'topbar') {
    return (
      <div
        ref={hostRef}
        className={`ss-mascot ss-mascot-topbar${isBusy ? ' is-busy' : ''}`}
      >
        <button
          type="button"
          className="ss-mascot-topbar-btn"
          style={{ width: px, height: Math.round(px * 0.9) }}
          onMouseEnter={handleMouseEnter}
          onClick={() => greetAndShowCard()}
          title={quiet ? '松松（安静模式）· 点击打招呼' : '松松 · 点击打招呼'}
          aria-label="松松，点击打招呼"
          aria-expanded={bubbleVisible}
        >
          <div ref={stageHostRef} className="ss-mascot-stage" />
          {isBusy && <span className="ss-mascot-busy-dot" aria-hidden="true" />}
        </button>

        {bubbleVisible && bubbleText && (
          <div className="ss-mascot-popover" role="status" aria-live="polite">
            <div className="ss-mascot-popover-head">
              <span className="ss-mascot-bubble-text">{renderedChars}</span>
              <button
                type="button"
                className="ss-mascot-mute-mini"
                onClick={handleToggleQuiet}
                title={quiet ? '开启操作自动提示' : '切换安静模式（仅点击回应）'}
                aria-label={quiet ? '开启操作自动提示' : '切换安静模式'}
              >
                {quiet ? <VolumeX size={11} /> : <Volume2 size={11} />}
              </button>
            </div>
            {showActions && actions.length > 0 && (
              <div className="ss-wb-chip-row">
                {actions.map((act) => (
                  <button
                    key={act.id}
                    type="button"
                    className="ss-mascot-chip-btn"
                    onClick={() => handleQuickAction(act.id)}
                  >
                    {act.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={`ss-mascot ss-mascot-workbench${isBusy ? ' is-busy' : ''}`}>
      <div className="ss-mascot-wb-perch">
        <button
          type="button"
          className="ss-mascot-wb-avatar"
          style={{ width: px, height: px }}
          onMouseEnter={handleMouseEnter}
          onClick={() => greetAndShowCard()}
          title="点击和松松打招呼"
          aria-label="点击和松松打招呼"
        >
          <div ref={stageHostRef} className="ss-mascot-stage" />
        </button>
        <div className="ss-mascot-wb-ledge" aria-hidden="true" />
      </div>

      <div className="ss-mascot-wb-chat">
        <div className="ss-wb-bubble" role="status" aria-live="polite">
          {bubbleText ? renderedChars : '点我和你打个招呼。'}
        </div>
        <div className="ss-wb-chip-row">
          {actions.map((act) => (
            <button
              key={act.id}
              type="button"
              className="ss-mascot-chip-btn"
              onClick={() => handleQuickAction(act.id)}
            >
              {act.label}
            </button>
          ))}
          <button
            type="button"
            className="ss-mascot-chip-btn"
            aria-pressed={quiet}
            onClick={handleToggleQuiet}
            title={quiet ? '开启操作自动提示' : '切换安静模式（仅点击回应）'}
          >
            {quiet ? <VolumeX size={12} /> : <Volume2 size={12} />}
            <span>{quiet ? '安静中' : '互动中'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
