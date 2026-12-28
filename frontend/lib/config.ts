export const SERVER_URL = (process.env.NEXT_PUBLIC_SERVER_URL ?? 'http://localhost:4000').replace(/\/$/, '');

export const DEFAULT_ROOMS = ['general', 'random', 'study'];

const KEY = 'livechat.session';

export interface ChatSession {
  username: string;
  room: string;
  adminKey?: string;
}

// sessionStorage is per browser tab, so every tab can be a different user (easy multi-client testing).
export function loadSession(): ChatSession | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as ChatSession) : null;
  } catch {
    return null;
  }
}

export function saveSession(s: ChatSession): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable: the session just won't survive a reload */
  }
}

export function clearSession(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
