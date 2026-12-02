import { api } from './api.js';
import { closeModal, openMainMenuModal } from './components/modals.js';
import { openPostDetailModal } from './components/postDetailModal.js';
import { checkAppUpdate } from './components/updateChecker.js';
import { handleCallSignals } from './components/videoCall.js';
import { resolveUrl } from './config.js';
import { icons } from './icons.js';
import {
  applyTheme,
  navigate,
  refreshSession,
  setAuthData,
  store,
  subscribe,
  toggleTheme,
} from './state.js';
import { h, renderAvatar } from './utils.js';
import { renderAiView } from './views/ai.js';
import { renderAuthView } from './views/auth.js';
import { renderCreateView } from './views/create.js';
import { renderExploreView } from './views/explore.js';
import { renderFeedView } from './views/feed.js';
import { renderMessagesView } from './views/messages.js';
import { renderNotificationsView } from './views/notifications.js';
import { renderProfileView } from './views/profile.js';
import { renderReelsView } from './views/reels.js';

const appRoot = document.getElementById('app');

let lastAuthState = null;
let lastRenderedRoute = null;
let lastRouteForceKey = 0;
let activeCleanup = null;

let shellNodes = null;
let viewContainer = null;

function badgeEl(count) {
  if (!count || count <= 0) return null;
  return h('span', { className: 'badge-dot' }, count > 99 ? '99+' : String(count));
}

function getActiveSection(route) {
  if (route === '/' || route === '') return 'home';
  if (route.startsWith('/explore')) return 'explore';
  if (route.startsWith('/create')) return 'create';
  if (route.startsWith('/reels')) return 'reels';
  if (route.startsWith('/notifications')) return 'notifications';
  if (route.startsWith('/messages')) return 'messages';
  if (route.startsWith('/ai')) return 'ai';
  if (route.startsWith('/profile')) return 'profile';
  return 'home';
}

function buildMobileTopBar(section, notifCount, msgCount) {
  return h(
    'header',
    { className: 'mobile-topbar' },
    h(
      'button',
      { type: 'button', className: 'brand-wordmark', onClick: () => navigate('/') },
      'PixGram'
    ),
    h(
      'div',
      { className: 'topbar-actions' },
      h(
        'button',
        {
          type: 'button',
          className: 'icon-btn',
          ariaLabel: 'PixAI Assistant',
          title: 'PixAI',
          onClick: () => navigate('/ai'),
        },
        icons.aiRing(22)
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'icon-btn',
          ariaLabel: 'Notifications',
          onClick: () => navigate('/notifications'),
        },
        icons.heart(section === 'notifications', 22),
        badgeEl(notifCount)
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'icon-btn',
          ariaLabel: 'Messages',
          onClick: () => navigate('/messages'),
        },
        icons.send(22),
        badgeEl(msgCount)
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'icon-btn',
          ariaLabel: 'Main Menu',
          onClick: () => openMainMenuModal(),
        },
        icons.menu(21)
      )
    )
  );
}

function buildMobileBottomNav(section) {
  return h(
    'nav',
    { className: 'mobile-bottomnav', ariaLabel: 'Primary navigation' },
    h(
      'button',
      {
        type: 'button',
        className: `bottom-nav-btn${section === 'home' ? ' active' : ''}`,
        ariaLabel: 'Home',
        onClick: () => navigate('/'),
      },
      icons.home(section === 'home', 24)
    ),
    h(
      'button',
      {
        type: 'button',
        className: `bottom-nav-btn${section === 'explore' ? ' active' : ''}`,
        ariaLabel: 'Explore',
        onClick: () => navigate('/explore'),
      },
      icons.search(24)
    ),
    h(
      'button',
      {
        type: 'button',
        className: `bottom-nav-btn${section === 'create' ? ' active' : ''}`,
        ariaLabel: 'Create post',
        onClick: () => navigate('/create'),
      },
      icons.plusSquare(25)
    ),
    h(
      'button',
      {
        type: 'button',
        className: `bottom-nav-btn${section === 'reels' ? ' active' : ''}`,
        ariaLabel: 'Reels',
        onClick: () => navigate('/reels'),
      },
      icons.reels(section === 'reels', 24)
    ),
    h(
      'button',
      {
        type: 'button',
        className: `bottom-nav-btn${section === 'profile' ? ' active' : ''}`,
        ariaLabel: 'Profile',
        onClick: () => navigate(`/profile/${encodeURIComponent(store.user.username)}`),
      },
      h('img', {
        src: resolveUrl(store.user.avatar_url || '/seed/avatar_default.png'),
        alt: store.user.username,
        className: 'bottom-nav-avatar',
      })
    )
  );
}

function buildDesktopSidebar(section, notifCount, msgCount) {
  const navItems = [
    { id: 'home', label: 'Home', path: '/', icon: icons.home(section === 'home', 22) },
    { id: 'explore', label: 'Search & Explore', path: '/explore', icon: icons.search(22) },
    { id: 'reels', label: 'Reels', path: '/reels', icon: icons.reels(section === 'reels', 22) },
    {
      id: 'messages',
      label: 'Messages',
      path: '/messages',
      icon: icons.send(22),
      badge: msgCount,
    },
    {
      id: 'notifications',
      label: 'Notifications',
      path: '/notifications',
      icon: icons.heart(section === 'notifications', 22),
      badge: notifCount,
    },
    { id: 'ai', label: 'PixAI', path: '/ai', icon: icons.aiRing(22) },
    { id: 'create', label: 'Create', path: '/create', icon: icons.plusSquare(22) },
    {
      id: 'profile',
      label: 'Profile',
      path: `/profile/${encodeURIComponent(store.user.username)}`,
      icon: renderAvatar(store.user.avatar_url, 24),
    },
  ];

  return h(
    'aside',
    { className: 'desktop-sidebar' },
    h(
      'div',
      { className: 'sidebar-brand' },
      h(
        'button',
        { type: 'button', className: 'brand-wordmark', onClick: () => navigate('/') },
        'PixGram'
      )
    ),
    ...navItems.map((item) =>
      h(
        'button',
        {
          type: 'button',
          className: `sidebar-nav-btn${section === item.id ? ' active' : ''}`,
          onClick: () => navigate(item.path),
        },
        item.icon,
        h('span', {}, item.label),
        badgeEl(item.badge)
      )
    ),
    h(
      'div',
      { className: 'sidebar-footer' },
      h(
        'button',
        {
          type: 'button',
          className: 'sidebar-nav-btn',
          style: { color: 'var(--danger)' },
          onClick: async () => {
            await api.post('/api/auth/logout');
            setAuthData({ user: null, badges: { unread_notifications: 0, unread_messages: 0 } });
            navigate('/login', { replace: true });
          },
        },
        icons.logout(20),
        h('span', {}, 'Log out')
      ),
      h(
        'button',
        { type: 'button', className: 'sidebar-nav-btn', onClick: toggleTheme },
        store.theme === 'light' ? icons.moon(20) : icons.sun(20),
        h(
          'span',
          {},
          store.theme === 'light' ? 'Dark Mode' : store.theme === 'dark' ? 'Cyber Mode' : 'Light Mode'
        )
      ),
      h(
        'button',
        { type: 'button', className: 'sidebar-nav-btn', onClick: () => openMainMenuModal() },
        icons.menu(20),
        h('span', {}, 'More Menu')
      )
    )
  );
}

function updateChrome() {
  if (!shellNodes) return;
  const section = getActiveSection(store.route);
  const notifCount = store.badges?.unread_notifications || 0;
  const msgCount = store.badges?.unread_messages || 0;

  const nextTop = buildMobileTopBar(section, notifCount, msgCount);
  const nextSide = buildDesktopSidebar(section, notifCount, msgCount);
  const nextBottom = buildMobileBottomNav(section);

  shellNodes.topBar.replaceWith(nextTop);
  shellNodes.sidebar.replaceWith(nextSide);
  shellNodes.bottomNav.replaceWith(nextBottom);

  shellNodes.topBar = nextTop;
  shellNodes.sidebar = nextSide;
  shellNodes.bottomNav = nextBottom;
}

function createRouteView(route) {
  if (route === '/' || route === '') return renderFeedView();
  if (route === '/explore') return renderExploreView();
  if (route === '/reels') return renderReelsView();
  if (route === '/create') return renderCreateView();
  if (route === '/notifications') return renderNotificationsView();
  if (route === '/messages') return renderMessagesView();
  if (route === '/ai') return renderAiView();
  if (route.startsWith('/profile/')) {
    const uname = decodeURIComponent(route.slice('/profile/'.length));
    return renderProfileView(uname);
  }
  if (route === '/profile') {
    return renderProfileView(store.user?.username);
  }
  return renderFeedView();
}

function renderApp() {
  const isAuthed = Boolean(store.user);

  if (!isAuthed) {
    if (activeCleanup) {
      activeCleanup();
      activeCleanup = null;
    }
    shellNodes = null;
    viewContainer = null;
    lastAuthState = false;
    lastRenderedRoute = store.route;
    appRoot.innerHTML = '';
    appRoot.appendChild(renderAuthView());
    return;
  }

  if (lastAuthState !== true || !shellNodes) {
    viewContainer = h('div', { id: 'view-container' });
    const section = getActiveSection(store.route);
    const notifCount = store.badges?.unread_notifications || 0;
    const msgCount = store.badges?.unread_messages || 0;

    const topBar = buildMobileTopBar(section, notifCount, msgCount);
    const sidebar = buildDesktopSidebar(section, notifCount, msgCount);
    const bottomNav = buildMobileBottomNav(section);
    const main = h('main', { className: 'main-content' }, viewContainer);
    const shell = h('div', { className: 'app-shell' }, topBar, sidebar, main, bottomNav);

    shellNodes = { shell, topBar, sidebar, bottomNav, main };
    appRoot.innerHTML = '';
    appRoot.appendChild(shell);
  }

  const routeChanged =
    store.route !== lastRenderedRoute ||
    (store.routeForceKey || 0) !== lastRouteForceKey ||
    lastAuthState !== true;
  if (routeChanged) {
    closeModal();
    if (activeCleanup) {
      activeCleanup();
      activeCleanup = null;
    }
    if (store.route === '/login') {
      store.route = '/';
      window.history.replaceState({}, '', '/');
    }
    lastAuthState = true;
    lastRenderedRoute = store.route;
    lastRouteForceKey = store.routeForceKey || 0;

    viewContainer.innerHTML = '';
    const viewNode = createRouteView(store.route);
    if (typeof viewNode?._cleanup === 'function') {
      activeCleanup = viewNode._cleanup;
    }
    viewContainer.appendChild(viewNode);
  }

  updateChrome();
}

async function boot() {
  applyTheme(store.theme);

  // Prevent accidental pinch-to-zoom / multi-touch browser zoom on mobile & WebView
  document.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });
  document.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches && e.touches.length > 1) e.preventDefault();
    },
    { passive: false }
  );

  window.addEventListener('popstate', () => {
    store.route = window.location.pathname || '/';
    renderApp();
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    store.deferredInstallPrompt = e;
    if (store.route === '/' && lastAuthState === true) {
      lastRenderedRoute = null;
      renderApp();
    }
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  subscribe(renderApp);
  await refreshSession();

  const urlParams = new URLSearchParams(window.location.search);
  const sharedPostId = Number(urlParams.get('post') || 0);
  if (sharedPostId > 0 && store.user) {
    openPostDetailModal(sharedPostId);
  }

  setTimeout(() => {
    checkAppUpdate({ force: false });
  }, 700);

  // Request Notification permission cleanly on first tap when logged in
  const askNotifOnce = () => {
    if (store.user && 'Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
    window.removeEventListener('pointerdown', askNotifOnce);
  };
  window.addEventListener('pointerdown', askNotifOnce, { passive: true });

  // Periodic unread badges check
  setInterval(() => {
    if (store.user && document.visibilityState === 'visible') {
      refreshSession();
    }
  }, 15000);

  // Incoming WebRTC Video/Voice call signal polling (works even if tab is in background)
  setInterval(async () => {
    if (!store.user) return;
    if (window.PixGramNative?.isInBackground && window.PixGramNative.isInBackground()) return;
    try {
      const res = await api.get('/api/calls/poll');
      if (res.signals && res.signals.length > 0) {
        await handleCallSignals(res.signals);
      }
    } catch {
      // ignore transient poll failures
    }
  }, 2000);
}

boot();
