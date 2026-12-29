import type { RigClipName } from './squirrelPlayer';

export type MascotEvent =
  | { type: 'busy'; text?: string }
  | { type: 'feedback'; action: 'success' | 'attention' | 'nod' | 'tap'; text: string }
  | { type: 'idle' }
  | { type: 'say'; text: string; action?: RigClipName }
  | { type: 'quiet'; quiet: boolean };

const QUIET_KEY = 'songsong.mascot.quiet';
const listeners = new Set<(event: MascotEvent) => void>();

let currentQuiet = (() => {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(QUIET_KEY) === '1';
  } catch {
    return false;
  }
})();

let currentBusyText: string | null = null;

function broadcast(event: MascotEvent) {
  listeners.forEach((fn) => {
    try {
      fn(event);
    } catch {
      // Ignore subscriber errors.
    }
  });
}

export function subscribeMascot(fn: (event: MascotEvent) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getMascotQuiet(): boolean {
  return currentQuiet;
}

export function setMascotQuiet(quiet: boolean): void {
  currentQuiet = Boolean(quiet);
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(QUIET_KEY, currentQuiet ? '1' : '0');
    }
  } catch {
    // Ignore storage errors.
  }
  broadcast({ type: 'quiet', quiet: currentQuiet });
}

export function getMascotBusyText(): string | null {
  return currentBusyText;
}

export function emitMascotBusy(text = '正在处理…'): void {
  currentBusyText = text;
  broadcast({ type: 'busy', text });
}

export function emitMascotFeedback(
  action: 'success' | 'attention' | 'nod' | 'tap',
  text: string,
): void {
  currentBusyText = null;
  broadcast({ type: 'feedback', action, text });
}

export function emitMascotIdle(): void {
  currentBusyText = null;
  broadcast({ type: 'idle' });
}

export function emitMascotSay(text: string, action?: RigClipName): void {
  broadcast({ type: 'say', text, action });
}
