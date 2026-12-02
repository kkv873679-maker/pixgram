import { api } from './api.js';

const listeners = new Set();

export const store = {
  user: null,
  badges: { unread_notifications: 0, unread_messages: 0, pending_follow_requests: 0 },
  route: window.location.pathname || '/',
  theme: localStorage.getItem('pg_theme') || localStorage.getItem('vg_theme') || 'light',
  deferredInstallPrompt: null,
  installDismissed: false,
  dmActivePeer: null,
  exploreQuery: '',
  pendingAudio: null,
  activeReelId: null,
  activeReelList: null,
  routeForceKey: 0,
};

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notify() {
  for (const fn of listeners) fn(store);
}

export function applyTheme(theme) {
  const valid = theme === 'dark' || theme === 'cyber' ? theme : 'light';
  store.theme = valid;
  localStorage.setItem('pg_theme', valid);
  document.documentElement.setAttribute('data-theme', valid);
  const meta = document.getElementById('meta-theme-color');
  if (meta) {
    meta.setAttribute('content', valid === 'dark' ? '#000000' : valid === 'cyber' ? '#070b14' : '#ffffff');
  }
  notify();
}

export function toggleTheme() {
  const order = ['light', 'dark', 'cyber'];
  const next = order[(order.indexOf(store.theme) + 1) % order.length];
  applyTheme(next);
}

export function navigate(path, { replace = false } = {}) {
  if (store.route !== path) {
    if (replace) {
      window.history.replaceState({}, '', path);
    } else {
      window.history.pushState({}, '', path);
    }
    store.route = path;
  }
  notify();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

export function openProfile(username) {
  navigate(`/profile/${encodeURIComponent(username)}`);
}

export function openMessagesWith(username) {
  store.dmActivePeer = username || null;
  navigate('/messages');
}

export function openReelsAt(postOrId, reelList = null) {
  const id = typeof postOrId === 'object' && postOrId !== null ? postOrId.id : postOrId;
  store.activeReelId = id || null;
  store.activeReelList = Array.isArray(reelList) && reelList.length ? reelList : null;
  store.routeForceKey = (store.routeForceKey || 0) + 1;
  if (store.route === '/reels') {
    notify();
    window.scrollTo({ top: 0, behavior: 'instant' });
    return;
  }
  navigate('/reels');
}

export async function refreshSession() {
  try {
    const data = await api.get('/api/auth/me');
    store.user = data.user || null;
    store.badges = data.badges || { unread_notifications: 0, unread_messages: 0, pending_follow_requests: 0 };
  } catch {
    store.user = null;
    store.badges = { unread_notifications: 0, unread_messages: 0, pending_follow_requests: 0 };
  }
  notify();
}

export function setAuthData(data) {
  store.user = data.user || null;
  store.badges = data.badges || { unread_notifications: 0, unread_messages: 0, pending_follow_requests: 0 };
  notify();
}
