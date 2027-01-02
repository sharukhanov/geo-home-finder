// Local query keys and tab notifications only. The server authenticates via HttpOnly cookie.
const STORAGE_KEY = "fatera-user-id";

function generateId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `u-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function getUserId(): string {
  try {
    let id = localStorage.getItem(STORAGE_KEY);
    if (!id) {
      id = generateId();
      localStorage.setItem(STORAGE_KEY, id);
    }
    return id;
  } catch {
    // localStorage can throw (Safari private mode, blocked site data). A shared
    // constant here would put every such visitor in the same bucket, showing
    // them each other's places — so fall back to a per-tab random id instead.
    // Their data simply won't survive a reload.
    if (!sessionId) sessionId = generateId();
    return sessionId;
  }
}

let sessionId: string | null = null;
