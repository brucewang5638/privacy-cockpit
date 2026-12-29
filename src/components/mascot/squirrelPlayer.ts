export type RigClipName =
  | 'idle'
  | 'tap'
  | 'busy'
  | 'success'
  | 'attention'
  | 'nod'
  | 'blink'
  | 'tail'
  | 'talk';

export const RIG_CLIPS: Record<RigClipName, { duration: number; loop: boolean }> = {
  idle: { duration: 4800, loop: true },
  tap: { duration: 2100, loop: false },
  busy: { duration: 960, loop: true },
  success: { duration: 1520, loop: false },
  attention: { duration: 1440, loop: false },
  nod: { duration: 1500, loop: false },
  blink: { duration: 1600, loop: false },
  tail: { duration: 1800, loop: false },
  talk: { duration: 2400, loop: true },
};

function getRigBaseUrl(): string {
  const base = import.meta.env.BASE_URL || '/';
  return `${base.endsWith('/') ? base : `${base}/`}squirrel-rig/`;
}

function createImg(filename: string, cls = ''): HTMLImageElement {
  const el = document.createElement('img');
  el.src = `${getRigBaseUrl()}${filename}`;
  el.width = 384;
  el.height = 384;
  el.className = cls ? `part-img ${cls}` : 'part-img';
  el.alt = '';
  el.decoding = 'async';
  el.draggable = false;
  return el;
}

function createBone(cls: string, ...children: Node[]): HTMLDivElement {
  const el = document.createElement('div');
  el.className = `bone ${cls}`;
  el.append(...children);
  return el;
}

function createArm(side: 'left' | 'right'): HTMLDivElement {
  const open = side === 'left' ? 'wave' : 'cheer';
  const skin = (cls: string, pose = '') => createImg(`paw-${side}${pose}.png`, cls);
  return createBone(
    `bone-paw-${side}`,
    skin(`part-idle-${side}`),
    createBone(
      `bone-shoulder-${side}`,
      skin(`part-upper-${side}`),
      createBone(
        `bone-elbow-${side}`,
        skin(`part-fore-${side}`, '-mid'),
        createBone(
          `bone-wrist-${side}`,
          skin(`part-paw-${side}-rest`),
          skin(`part-paw-${side}-mid`, '-mid'),
          skin(`part-paw-${side}-${open}`, `-${open}`),
        ),
      ),
    ),
  );
}

export class SquirrelPlayerElement extends HTMLElement {
  private stage: HTMLDivElement;
  private _baseState: 'idle' | 'busy' = 'idle';
  private _state: RigClipName = 'idle';
  private _cycle = 0;
  private _speaking = false;
  private _paused = false;
  private _explicitPlaying = false;
  private _clipTimer = 0;
  private _settleFrame = 0;
  private _reducedMotionQuery: MediaQueryList | null;
  private _onMotionPrefChange: () => void;

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = `${getRigBaseUrl()}squirrel-rig.css`;

    this.stage = document.createElement('div');
    this.stage.className = 'rig-stage state-idle cycle-0';

    const headTalk = createBone(
      'bone-head-talk',
      createImg('head.png'),
      createImg('eye-half.png', 'face-eye-half'),
      createImg('eye-closed.png', 'face-eye-closed'),
      createImg('face-happy.png', 'face-happy'),
      createImg('mouth-base.png', 'mouth-base'),
      createImg('mouth-open.png', 'mouth-open'),
    );

    const rigRoot = createBone(
      'bone-root',
      createBone('bone-tail', createBone('bone-tail-gesture', createImg('tail.png'))),
      createBone('bone-torso', createImg('torso.png')),
      createArm('left'),
      createArm('right'),
      createBone('bone-ambient-scarf', createBone('bone-scarf', createImg('scarf.png'))),
      createBone('bone-ambient-head', createBone('bone-head', headTalk)),
      createBone(
        'bone-clapper',
        createImg('clapper-base.png'),
        createBone('bone-clapper-arm', createImg('clapper-arm.png')),
      ),
    );

    const sparkle1 = document.createElement('div');
    sparkle1.className = 'rig-sparkle rig-sparkle-1';
    const sparkle2 = document.createElement('div');
    sparkle2.className = 'rig-sparkle rig-sparkle-2';
    rigRoot.append(sparkle1, sparkle2);

    this.stage.append(createBone('bone-ambient-root', rigRoot));
    root.append(link, this.stage);

    this._reducedMotionQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    this._onMotionPrefChange = () => this._syncStage();
  }

  connectedCallback() {
    this._reducedMotionQuery?.addEventListener('change', this._onMotionPrefChange);
    this._syncStage();
  }

  disconnectedCallback() {
    this._reducedMotionQuery?.removeEventListener('change', this._onMotionPrefChange);
    this._clearTimer();
    this._cancelSettle();
  }

  private _clearTimer() {
    if (this._clipTimer) {
      window.clearTimeout(this._clipTimer);
      this._clipTimer = 0;
    }
  }

  private _cancelSettle() {
    if (this._settleFrame) {
      cancelAnimationFrame(this._settleFrame);
      this._settleFrame = 0;
    }
  }

  private _isReducedMotion(): boolean {
    return Boolean(this._reducedMotionQuery?.matches);
  }

  private _effectivePlaying(): boolean {
    if (this._paused) return false;
    if (this._isReducedMotion() && !this._explicitPlaying) return false;
    return true;
  }

  private _syncStage() {
    const wasSpeaking = this.dataset.speaking === 'true';
    const playing = this._effectivePlaying();
    const pose: RigClipName = this._state === 'idle' && this._speaking ? 'talk' : this._state;
    const classes = ['rig-stage', `state-${pose}`, `cycle-${this._cycle}`];
    if (this._speaking) classes.push('is-speaking');
    if (!playing) classes.push('is-paused');

    this.dataset.state = pose;
    this.dataset.cycle = String(this._cycle);
    this.dataset.playing = String(playing);
    this.dataset.speaking = String(this._speaking);
    this.stage.className = classes.join(' ');

    if (this._speaking) {
      this._cancelSettle();
    } else if (wasSpeaking && playing) {
      this._startSettle();
    }
  }

  private _startSettle() {
    this._cancelSettle();
    if (!this.shadowRoot) return;
    const targets = ['.mouth-open', '.bone-head-talk']
      .map((sel) => this.shadowRoot?.querySelector(sel)?.getAnimations?.()[0])
      .filter((anim): anim is Animation => Boolean(anim && typeof anim.currentTime === 'number'));
    if (!targets.length) return;

    const tracks = targets.map((anim) => {
      const timing = anim.effect?.getTiming?.();
      const period = Number(timing?.duration) || 2400;
      const from = Number(anim.currentTime) || 0;
      const rem = ((from % period) + period) % period;
      const to = rem <= period / 2 ? from - rem : from + (period - rem);
      return { anim, from, to };
    });

    if (tracks.every((t) => Math.abs(t.to - t.from) < 1)) {
      for (const t of tracks) t.anim.currentTime = 0;
      return;
    }

    let start: number | null = null;
    const duration = 220;
    const step = (ts: number) => {
      if (this._speaking) {
        this._settleFrame = 0;
        return;
      }
      if (start === null) start = ts;
      const progress = Math.min(1, Math.max(0, (ts - start) / duration));
      const eased = 1 - (1 - progress) ** 3;
      for (const t of tracks) {
        t.anim.currentTime = progress >= 1 ? 0 : t.from + (t.to - t.from) * eased;
      }
      this._settleFrame = progress < 1 ? requestAnimationFrame(step) : 0;
    };
    this._settleFrame = requestAnimationFrame(step);
  }

  setBaseState(state: 'idle' | 'busy') {
    this._clearTimer();
    this._baseState = state === 'busy' ? 'busy' : 'idle';
    this._state = this._baseState;
    this._explicitPlaying = this._baseState === 'busy';
    this._syncStage();
  }

  playClip(state: RigClipName, opts: { onDone?: () => void } = {}) {
    const name: RigClipName = state in RIG_CLIPS ? state : 'idle';
    const clip = RIG_CLIPS[name];
    this._clearTimer();
    this._state = name;
    this._explicitPlaying = true;
    this._cycle = 1 - this._cycle;
    this._syncStage();

    if (!clip.loop) {
      this._clipTimer = window.setTimeout(() => {
        this._clipTimer = 0;
        this._state = this._baseState;
        this._explicitPlaying = this._baseState === 'busy';
        this._cycle = 1 - this._cycle;
        this._syncStage();
        opts.onDone?.();
      }, clip.duration);
    }
    return clip;
  }

  setSpeaking(value: boolean) {
    const next = Boolean(value);
    if (next === this._speaking) return;
    this._speaking = next;
    this._syncStage();
  }

  setPaused(value: boolean) {
    const next = Boolean(value);
    if (next === this._paused) return;
    this._paused = next;
    this._syncStage();
  }
}

export function registerSquirrelPlayer(): void {
  if (typeof window === 'undefined' || !('customElements' in window)) return;
  if (!window.customElements.get('squirrel-player')) {
    window.customElements.define('squirrel-player', SquirrelPlayerElement);
  }
}
