import { resolveUrl } from './config.js';
import { icons } from './icons.js';

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [key, val] of Object.entries(props)) {
      if (val === undefined || val === null || val === false) continue;
      if (key === 'className') {
        el.className = val;
      } else if (key === 'style' && typeof val === 'object') {
        Object.assign(el.style, val);
      } else if (key === 'dataset' && typeof val === 'object') {
        Object.assign(el.dataset, val);
      } else if (key.startsWith('on') && typeof val === 'function') {
        el.addEventListener(key.slice(2).toLowerCase(), val);
      } else if (key in el && key !== 'list') {
        try {
          el[key] = val;
        } catch {
          el.setAttribute(key, String(val));
        }
      } else {
        el.setAttribute(key, val === true ? '' : String(val));
      }
    }
  }

  const appendChild = (child) => {
    if (child === undefined || child === null || child === false) return;
    if (Array.isArray(child)) {
      for (const nested of child) appendChild(nested);
    } else if (child instanceof Node) {
      el.appendChild(child);
    } else {
      el.appendChild(document.createTextNode(String(child)));
    }
  };

  for (const child of children) appendChild(child);
  return el;
}

export function formatRelativeTime(ts) {
  const diffSec = Math.max(0, Math.floor((Date.now() - Number(ts || 0)) / 1000));
  if (diffSec < 45) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  if (diffSec < 7 * 86400) return `${Math.floor(diffSec / 86400)}d`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatCount(num) {
  const n = Number(num || 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return n.toLocaleString();
}

export function showToast(message, isError = false) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const toast = h('div', { className: `toast${isError ? ' error' : ''}` }, message);
  root.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 3000);
}

export function renderAvatar(url, size = 36, { ring = false, seen = false, closeFriend = false, online = false, alt = 'User avatar' } = {}) {
  const img = h('img', {
    src: resolveUrl(url || '/seed/avatar_default.png'),
    alt,
    className: 'avatar-img',
    style: { width: `${size}px`, height: `${size}px` },
    loading: 'lazy',
  });
  let core = img;
  if (ring) {
    core = h('span', { className: `avatar-ring${seen ? ' seen' : ''}${closeFriend ? ' close-friend' : ''}` }, img);
  }
  if (online) {
    return h('span', { className: 'avatar-online-wrap' }, core, h('span', { className: 'online-dot', title: 'Active now' }));
  }
  return core;
}

export function renderVerifiedBadge() {
  return h('span', { className: 'verified-badge', title: 'Verified' }, icons.verified(14));
}

export function renderUsernameLabel(user, onClick) {
  return h(
    'button',
    {
      type: 'button',
      className: 'post-author-name',
      onClick: (e) => {
        e.stopPropagation();
        if (onClick) onClick(user.username);
      },
    },
    user.username,
    user.is_verified ? renderVerifiedBadge() : null
  );
}
