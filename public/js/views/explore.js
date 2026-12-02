import { api } from '../api.js';
import { openPostOrReel } from '../components/postDetailModal.js';
import { resolveUrl } from '../config.js';
import { icons } from '../icons.js';
import { navigate, openProfile } from '../state.js';
import {
  formatCount,
  h,
  renderAvatar,
  renderVerifiedBadge,
  showToast,
} from '../utils.js';

const EXPLORE_CHIPS = [
  { label: 'All', q: '' },
  { label: 'Reels', mode: 'reels' },
  { label: 'Travel', q: 'travel' },
  { label: 'Music', q: 'music' },
  { label: 'Vlogs', q: 'vlog' },
  { label: 'Photography', q: 'photo' },
];

export function renderExploreView() {
  let activeChip = EXPLORE_CHIPS[0];
  const container = h('div', { className: 'page-container' });

  const searchInput = h('input', {
    type: 'search',
    className: 'search-input',
    placeholder: 'Search real people, places, or posts...',
  });

  const searchRow = h(
    'div',
    { style: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '10px' } },
    h(
      'div',
      { className: 'search-bar-box', style: { flex: 1, marginBottom: 0 } },
      h('span', { className: 'search-bar-icon' }, icons.search(18)),
      searchInput
    ),
    h(
      'button',
      {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        style: { padding: '8px 12px' },
        title: 'Ask PixAI',
        onClick: () => navigate('/ai'),
      },
      icons.aiRing(18),
      'PixAI'
    )
  );

  const chipRow = h('div', { className: 'chip-row' });
  const usersSlot = h('div');
  const gridSlot = h('div');

  container.append(searchRow, chipRow, usersSlot, gridSlot);

  function renderChips() {
    chipRow.innerHTML = '';
    for (const c of EXPLORE_CHIPS) {
      chipRow.appendChild(
        h(
          'button',
          {
            type: 'button',
            className: `pill-tab${activeChip === c && !searchInput.value.trim() ? ' active' : ''}`,
            onClick: () => {
              activeChip = c;
              searchInput.value = '';
              renderChips();
              runSearch('', c.mode || 'all', c.q || '');
            },
          },
          c.label
        )
      );
    }
  }

  async function runSearch(typedQ, mode = 'all', chipQ = '') {
    const q = typedQ || chipQ;
    try {
      const [usersData, postsData] = await Promise.all([
        api.get(`/api/users/search?q=${encodeURIComponent(typedQ)}&limit=12`),
        api.get(`/api/posts?mode=${encodeURIComponent(mode)}&q=${encodeURIComponent(q)}&limit=45`),
      ]);

      usersSlot.innerHTML = '';
      const otherUsers = (usersData.users || []).filter((u) => !u.is_self);
      if (otherUsers.length > 0) {
        const list = h('div', { className: 'user-list-card' });
        list.appendChild(
          h(
            'div',
            { style: { padding: '10px 14px', fontWeight: 700, fontSize: '13px', color: 'var(--text-secondary)', borderBottom: '1px solid var(--border-subtle)' } },
            typedQ ? 'Accounts' : 'People on PixGram'
          )
        );
        for (const u of otherUsers) {
          const followBtn = h(
            'button',
            {
              type: 'button',
              className: `btn btn-sm ${u.is_following || u.has_pending_request ? 'btn-secondary' : 'btn-primary'}`,
              onClick: async (e) => {
                e.stopPropagation();
                try {
                  const active = u.is_following || u.has_pending_request;
                  const res = active
                    ? await api.del(`/api/users/${encodeURIComponent(u.username)}/follow`)
                    : await api.post(`/api/users/${encodeURIComponent(u.username)}/follow`);
                  u.is_following = res.is_following;
                  u.has_pending_request = Boolean(res.has_pending_request);
                  followBtn.textContent = u.is_following ? 'Following' : u.has_pending_request ? 'Requested' : 'Follow';
                  followBtn.className = `btn btn-sm ${u.is_following || u.has_pending_request ? 'btn-secondary' : 'btn-primary'}`;
                } catch (err) {
                  showToast(err.message, true);
                }
              },
            },
            u.is_following ? 'Following' : 'Follow'
          );

          list.appendChild(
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
                renderAvatar(u.avatar_url, 40),
                h(
                  'div',
                  { style: { minWidth: 0 } },
                  h('div', { style: { fontWeight: 700 } }, u.username, u.is_verified ? renderVerifiedBadge() : null),
                  h('div', { className: 'user-row-sub' }, u.full_name)
                )
              ),
              followBtn
            )
          );
        }
        usersSlot.appendChild(list);
      }

      gridSlot.innerHTML = '';
      if (!postsData.posts.length) {
        gridSlot.appendChild(
          h(
            'div',
            { className: 'empty-state' },
            icons.search(36),
            h('h3', {}, typedQ ? 'No matching posts' : 'No public posts yet'),
            h('p', {}, typedQ ? 'Try a different keyword.' : 'Share a photo or reel to appear in Explore!'),
            !typedQ
              ? h(
                  'button',
                  { type: 'button', className: 'btn btn-primary', onClick: () => navigate('/create') },
                  'Create First Post'
                )
              : null
          )
        );
        return;
      }

      const grid = h('div', { className: 'media-grid' });
      const reelItems = postsData.posts.filter((p) => p.media_type === 'video');
      for (const post of postsData.posts) {
        const isMulti = Array.isArray(post.media) && post.media.length > 1;
        const mediaEl =
          post.media_type === 'video'
            ? h('video', { src: resolveUrl(post.media_url), muted: true, playsInline: true, preload: 'metadata' })
            : h('img', { src: resolveUrl(post.media_url), alt: post.caption || 'Explore post', loading: 'lazy' });

        const topBadge =
          post.media_type === 'video'
            ? h('span', { className: 'grid-badge-top' }, icons.reels(false, 18))
            : isMulti
            ? h('span', { className: 'grid-badge-top' }, icons.carousel(18))
            : null;

        grid.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: 'grid-tile',
              onClick: () =>
                openPostOrReel(post, {
                  onDeleted: () => runSearch(searchInput.value.trim()),
                  reelList: reelItems,
                }),
            },
            mediaEl,
            topBadge,
            h(
              'div',
              { className: 'grid-tile-overlay' },
              h('span', {}, `♥ ${formatCount(post.likes_count)}`),
              h('span', {}, `💬 ${formatCount(post.comments_count)}`)
            )
          )
        );
      }
      gridSlot.appendChild(grid);
    } catch (err) {
      showToast(err.message, true);
    }
  }

  let debounce;
  searchInput.addEventListener('input', () => {
    clearTimeout(debounce);
    renderChips();
    debounce = setTimeout(() => runSearch(searchInput.value.trim()), 220);
  });

  renderChips();
  runSearch('');
  return container;
}
