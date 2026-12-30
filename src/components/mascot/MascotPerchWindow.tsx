import { getMascotQuiet } from './mascotStore';
import { useCallback, useEffect, useRef } from 'react';
import { emit, listen } from '@tauri-apps/api/event';
import {
  RIG_CLIPS,
  registerSquirrelPlayer,
  type RigClipName,
  type SquirrelPlayerElement,
} from './squirrelPlayer';
import './MascotPerchWindow.css';

interface PerchCommandPayload {
  type: 'busy' | 'feedback' | 'idle' | 'say';
  action?: RigClipName;
  speakMs?: number;
}

const HOVER_COOLDOWN_MS = 2500;
const HOVER_CLIPS: readonly RigClipName[] = ['tail', 'nod'];

export function MascotPerchWindow() {
  const stageHostRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<SquirrelPlayerElement | null>(null);
  const busyRef = useRef(false);
  const hoverCooldownUntilRef = useRef(0);
  const timersRef = useRef<{ speak?: number; pause?: number }>({});

  const clearTimer = useCallback((key: 'speak' | 'pause') => {
    const id = timersRef.current[key];
    if (id !== undefined) {
      window.clearTimeout(id);
      timersRef.current[key] = undefined;
    }
  }, []);

  const playAction = useCallback(
    (clip: RigClipName, speakMs = 0) => {
      const player = playerRef.current;
      if (!player) return;
      clearTimer('speak');
      clearTimer('pause');

      player.setPaused(false);
      player.playClip(clip);

      if (speakMs > 0) {
        player.setSpeaking(true);
        timersRef.current.speak = window.setTimeout(() => {
          playerRef.current?.setSpeaking(false);
        }, speakMs);
      }

      const clipMs = RIG_CLIPS[clip].duration;
      timersRef.current.pause = window.setTimeout(() => {
        if (!busyRef.current) {
          playerRef.current?.setPaused(true);
        }
      }, Math.max(clipMs, speakMs) + 120);
    },
    [clearTimer],
  );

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
    el.setBaseState('idle');
    el.setPaused(true);

    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<PerchCommandPayload>('mascot-perch:command', (event) => {
      const cmd = event.payload;
      if (!cmd) return;
      if (cmd.type === 'busy') {
        busyRef.current = true;
        clearTimer('pause');
        el.setPaused(false);
        el.setBaseState('busy');
        if (cmd.speakMs && cmd.speakMs > 0) {
          clearTimer('speak');
          el.setSpeaking(true);
          timersRef.current.speak = window.setTimeout(() => {
            playerRef.current?.setSpeaking(false);
          }, cmd.speakMs);
        }
      } else if (cmd.type === 'idle') {
        busyRef.current = false;
        clearTimer('speak');
        clearTimer('pause');
        el.setBaseState('idle');
        el.setSpeaking(false);
        el.setPaused(true);
      } else if (cmd.type === 'feedback' || cmd.type === 'say') {
        busyRef.current = false;
        el.setBaseState('idle');
        playAction(cmd.action ?? 'tap', cmd.speakMs ?? 1200);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
      clearTimer('speak');
      clearTimer('pause');
      host.innerHTML = '';
      playerRef.current = null;
    };
  }, [clearTimer, playAction]);

  const handleMouseEnter = () => {
    if (getMascotQuiet() || busyRef.current) return;
    const now = Date.now();
    if (now < hoverCooldownUntilRef.current) return;
    hoverCooldownUntilRef.current = now + HOVER_COOLDOWN_MS;
    const clip = HOVER_CLIPS[Math.floor(Math.random() * HOVER_CLIPS.length)];
    playAction(clip, 0);
  };

  const handleClick = () => {
    playAction('tap', 1600);
    void emit('mascot-perch:clicked', {});
  };

  return (
    <div className="ss-perch-root">
      <button
        type="button"
        className="ss-perch-btn"
        aria-label="松松，点击打招呼"
        title="点击和松松打招呼"
        onMouseEnter={handleMouseEnter}
        onClick={handleClick}
      >
        <div ref={stageHostRef} className="ss-perch-stage" />
      </button>
    </div>
  );
}
