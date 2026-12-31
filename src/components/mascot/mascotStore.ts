import type { RigClipName } from './squirrelPlayer';
import { maskEmailsInText } from '../../utils/privacy';

export type MascotEvent =
  | { type: 'busy'; text?: string }
  | { type: 'feedback'; action: 'success' | 'attention' | 'nod' | 'tap'; text: string }
  | { type: 'idle' }
  | { type: 'say'; text: string; action?: RigClipName }
  | { type: 'quiet'; quiet: boolean }
  | { type: 'perch'; enabled: boolean };

const QUIET_KEY = 'songsong.mascot.quiet';
const PERCH_KEY = 'songsong.mascot.perch';
const listeners = new Set<(event: MascotEvent) => void>();

let currentQuiet = (() => {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(QUIET_KEY) !== '0';
  } catch {
    return true;
  }
})();

let currentPerchEnabled = (() => {
  try {
    return typeof window === 'undefined' || window.localStorage.getItem(PERCH_KEY) !== '0';
  } catch {
    return true;
  }
})();

let currentBusyText: string | null = null;

// 独立松松窗口也要跟随主窗口的安静模式。
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== QUIET_KEY) return;
    currentQuiet = event.newValue !== '0';
    broadcast({ type: 'quiet', quiet: currentQuiet });
  });
}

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

export function getMascotPerchEnabled(): boolean {
  return currentPerchEnabled;
}

export function setMascotPerchEnabled(enabled: boolean): void {
  currentPerchEnabled = Boolean(enabled);
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(PERCH_KEY, currentPerchEnabled ? '1' : '0');
    }
  } catch {
    // Ignore storage errors.
  }
  broadcast({ type: 'perch', enabled: currentPerchEnabled });
}

export function getMascotBusyText(): string | null {
  return currentBusyText;
}

export function emitMascotBusy(text = '正在处理…'): void {
  const safeText = maskEmailsInText(text);
  currentBusyText = safeText;
  broadcast({ type: 'busy', text: safeText });
}

export function emitMascotFeedback(
  action: 'success' | 'attention' | 'nod' | 'tap',
  text: string,
): void {
  const safeText = maskEmailsInText(text);
  currentBusyText = null;
  broadcast({ type: 'feedback', action, text: safeText });
}

export function emitMascotIdle(): void {
  currentBusyText = null;
  broadcast({ type: 'idle' });
}

export function emitMascotSay(text: string, action?: RigClipName): void {
  broadcast({ type: 'say', text: maskEmailsInText(text), action });
}
