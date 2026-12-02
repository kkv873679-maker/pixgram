import { api } from '../api.js';
import { createPostCard } from '../components/postCard.js';
import { createStoriesTray } from '../components/storiesTray.js';
import { icons } from '../icons.js';
import { navigate, openProfile, store } from '../state.js';
import {
  h,
  renderAvatar,
  renderVerifiedBadge,
  showToast,
} from '../utils.js';

export function renderFeedView() {
  let feedMode = 'all';

  const root = h('div', { className: 'feed-layout' });
  const feedCol = h('div', { className: 'feed-column' });
  const rightCol = h('aside', { className: 'feed-sidebar-right' });

  const storiesTray = createStoriesTray();
  const tabsRow = h('div', { className: 'feed-tabs' });
  const installSlot = h('div');
  const suggestedSlot = h('div');
  const postsSlot = h('div');

  feedCol.append(storiesTray, tabsRow, installSlot, suggestedSlot, postsSlot);
  root.append(feedCol, rightCol);

  function renderInstallBanner() {
    installSlot.innerHTML = '';
    if (!store.deferredInstallPrompt || store.installDismissed) return;
    installSlot.appendChild(
      h(
        'div',
        { className: 'pwa-banner' },
        h(
          'div',
          {},
          h('div', { style: { fontWeight: 700, fontSize: '13px' } }, 'Install PixGram App'),
          h('div', { className: 'user-row-sub' }, 'Add to Home Screen for full-screen app experience')
        ),
        h(
          'div',
          { style: { display: 'flex', gap: '6px', alignItems: 'center' } },
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              onClick: async () => {
                const promptEvt = store.deferredInstallPrompt;
                if (!promptEvt) return;
                promptEvt.prompt();
                await promptEvt.userChoice;
                store.deferredInstallPrompt = null;
                renderInstallBanner();
              },
            },
            icons.download(15),
            'Install'
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'icon-btn',
              onClick: () => {
                store.installDismissed = true;
                renderInstallBanner();
              },
            },
            icons.close(16)
          )
        )
      )
    );
  }

  function renderTabs() {
    tabsRow.innerHTML = '';
    tabsRow.append(
      h(
        'button',
        {
          type: 'button',
          className: `pill-tab${feedMode === 'all' ? ' active' : ''}`,
          onClick: () => {
            feedMode = 'all';
            renderTabs();
            loadFeed();
          },
        },
        'For You'
      ),
      h(
        'button',
        {
          type: 'button',
          className: `pill-tab${feedMode === 'following' ? ' active' : ''}`,
          onClick: () => {
            feedMode = 'following';
            renderTabs();
            loadFeed();
          },
        },
        'Following'
      )
    );
  }

  async function loadSuggested() {
    try {
      const data = await api.get('/api/users/suggested?limit=6');
      suggestedSlot.innerHTML = '';
      rightCol.innerHTML = '';

      if (store.user) {
        rightCol.appendChild(
          h(
            'div',
            { className: 'user-list-card', style: { padding: '12px' } },
            h(
              'button',
              {
                type: 'button',
                className: 'user-row-left',
                style: { width: '100%' },
                onClick: () => openProfile(store.user.username),
              },
              renderAvatar(store.user.avatar_url, 46),
              h(
                'div',
                { style: { minWidth: 0 } },
                h('div', { style: { fontWeight: 700 } }, store.user.username),
                h('div', { className: 'user-row-sub' }, store.user.full_name)
              )
            )
          )
        );
      }

      if (!data.users.length) return;

      const strip = h('div', { className: 'suggested-strip' });
      const sidebarList = h('div', { className: 'user-list-card' });
      sidebarList.appendChild(
        h(
          'div',
          { style: { padding: '12px 14px 6px', fontWeight: 700, color: 'var(--text-secondary)', fontSize: '13px' } },
          'Suggested for you'
        )
      );

      for (const u of data.users) {
        const makeFollowHandler = (btn) => async () => {
          try {
            const res = u.is_following
              ? await api.del(`/api/users/${encodeURIComponent(u.username)}/follow`)
              : await api.post(`/api/users/${encodeURIComponent(u.username)}/follow`);
            u.is_following = res.is_following;
            btn.textContent = u.is_following ? 'Following' : 'Follow';
            btn.className = `btn btn-sm ${u.is_following ? 'btn-secondary' : 'btn-primary'}`;
            if (feedMode === 'following') loadFeed();
          } catch (err) {
            showToast(err.message, true);
          }
        };

        const miniBtn = h('button', { type: 'button', className: 'btn btn-primary btn-sm btn-full' }, 'Follow');
        miniBtn.addEventListener('click', makeFollowHandler(miniBtn));

        strip.appendChild(
          h(
            'div',
            { className: 'suggested-card-mini' },
            h(
              'button',
              { type: 'button', onClick: () => openProfile(u.username) },
              renderAvatar(u.avatar_url, 52, { ring: true })
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'username-ellipsis',
                onClick: () => openProfile(u.username),
              },
              u.username,
              u.is_verified ? renderVerifiedBadge() : null
            ),
            h('div', { className: 'user-row-sub', style: { maxWidth: '110px' } }, u.full_name),
            miniBtn
          )
        );

        const sideBtn = h('button', { type: 'button', className: 'btn btn-primary btn-sm' }, 'Follow');
        sideBtn.addEventListener('click', makeFollowHandler(sideBtn));
        sidebarList.appendChild(
          h(
            'div',
            { className: 'user-row' },
            h(
              'button',
              {
                type: 'button',
                className: 'user-row-left',
                onClick: () => openProfile(u.username),
              },
              renderAvatar(u.avatar_url, 36),
              h(
                'div',
                { style: { minWidth: 0 } },
                h('div', { style: { fontWeight: 700, fontSize: '13px' } }, u.username),
                h('div', { className: 'user-row-sub' }, u.full_name)
              )
            ),
            sideBtn
          )
        );
      }

      suggestedSlot.appendChild(strip);
      rightCol.appendChild(sidebarList);
    } catch {
      // non-fatal
    }
  }

  async function loadFeed() {
    postsSlot.innerHTML = '';
    postsSlot.appendChild(h('div', { className: 'empty-state' }, 'Loading feed...'));

    try {
      const data = await api.get(`/api/posts?mode=${encodeURIComponent(feedMode)}&limit=30`);
      postsSlot.innerHTML = '';

      if (!data.posts.length) {
        postsSlot.appendChild(
          h(
            'div',
            { className: 'empty-state welcome-card' },
            icons.camera(44),
            h('h3', {}, feedMode === 'following' ? 'Your Following feed is quiet' : 'Welcome to PixGram'),
            h(
              'p',
              {},
              feedMode === 'following'
                ? 'Follow people on PixGram or switch to For You.'
                : 'No posts yet — share your first photo or reel, or discover real people!'
            ),
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '12px' } },
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-primary',
                  onClick: () => {
                    if (feedMode === 'following') {
                      feedMode = 'all';
                      renderTabs();
                      loadFeed();
                    } else {
                      navigate('/create');
                    }
                  },
                },
                feedMode === 'following' ? 'Explore For You' : 'Create Post'
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-secondary',
                  onClick: () => navigate('/explore'),
                },
                'Find People'
              )
            )
          )
        );
        return;
      }

      for (const post of data.posts) {
        const card = createPostCard(post, {
          onDelete: () => loadFeed(),
        });
        postsSlot.appendChild(card);
      }
    } catch (err) {
      postsSlot.innerHTML = '';
      postsSlot.appendChild(h('div', { className: 'empty-state' }, err.message));
    }
  }

  const ptrIndicator = h('div', { className: 'ptr-indicator' }, '↓ Pull down to refresh');
  feedCol.prepend(ptrIndicator);

  let pullStartY = 0;
  let pulling = false;
  root.addEventListener(
    'touchstart',
    (e) => {
      if (window.scrollY <= 2 && e.touches?.[0]) {
        pullStartY = e.touches[0].clientY;
        pulling = true;
      }
    },
    { passive: true }
  );
  root.addEventListener(
    'touchmove',
    (e) => {
      if (!pulling || !e.touches?.[0]) return;
      const diff = e.touches[0].clientY - pullStartY;
      if (diff > 28 && window.scrollY <= 2) {
        ptrIndicator.classList.add('visible');
        ptrIndicator.textContent = diff > 85 ? '↻ Release to refresh' : '↓ Pull down to refresh';
      } else {
        ptrIndicator.classList.remove('visible');
      }
    },
    { passive: true }
  );
  root.addEventListener('touchend', () => {
    if (!pulling) return;
    pulling = false;
    if (ptrIndicator.classList.contains('visible') && ptrIndicator.textContent.includes('Release')) {
      ptrIndicator.textContent = 'Refreshing...';
      Promise.all([storiesTray.reload(), loadSuggested(), loadFeed()]).finally(() => {
        ptrIndicator.classList.remove('visible');
      });
    } else {
      ptrIndicator.classList.remove('visible');
    }
  });

  renderTabs();
  renderInstallBanner();
  loadSuggested();
  loadFeed();

  return root;
}
