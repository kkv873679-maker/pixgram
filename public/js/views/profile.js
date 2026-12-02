import { api } from '../api.js';
import { openQrProfileModal } from '../components/instaExtras.js';
import {
  openCreateHighlightModal,
  openEditProfileModal,
  openFollowListModal,
  openMainMenuModal,
} from '../components/modals.js';
import { openPostOrReel } from '../components/postDetailModal.js';
import { openStoryViewer } from '../components/storyViewer.js';
import { startCall } from '../components/videoCall.js';
import { resolveUrl } from '../config.js';
import { icons } from '../icons.js';
import {
  navigate,
  openMessagesWith,
  setAuthData,
  store,
  toggleTheme,
} from '../state.js';
import {
  formatCount,
  h,
  renderAvatar,
  renderVerifiedBadge,
  showToast,
} from '../utils.js';

function safeExternalUrl(raw) {
  const val = String(raw || '').trim();
  if (!val) return null;
  if (/^https?:\/\//i.test(val)) return val;
  if (/^[a-z0-9.-]+\.[a-z]{2,}/i.test(val)) return `https://${val}`;
  return null;
}

export function renderProfileView(usernameParam) {
  const targetUsername = usernameParam || store.user?.username;
  let activeTab = 'posts';
  let activeCollectionId = null;
  let savedCollections = [];
  let profileData = null;
  let allPosts = [];
  let highlights = [];
  let userStoryGroups = [];

  const container = h('div', { className: 'page-container' });
  container.appendChild(h('div', { className: 'empty-state' }, 'Loading profile...'));

  async function loadProfile() {
    if (!targetUsername) {
      navigate('/login');
      return;
    }
    try {
      const [profileRes, hlRes, storiesRes] = await Promise.all([
        api.get(`/api/users/${encodeURIComponent(targetUsername)}`),
        api.get(`/api/users/${encodeURIComponent(targetUsername)}/highlights`),
        api.get('/api/stories'),
      ]);
      profileData = profileRes.user;
      allPosts = profileRes.posts || [];
      highlights = hlRes.highlights || [];
      userStoryGroups = (storiesRes.groups || []).filter(
        (g) => g.user.username.toLowerCase() === profileData.username.toLowerCase()
      );
      renderProfile();
    } catch (err) {
      container.innerHTML = '';
      container.appendChild(h('div', { className: 'empty-state' }, h('h3', {}, err.message)));
    }
  }

  async function renderTabGrid(gridSlot) {
    gridSlot.innerHTML = '';
    let items = allPosts;

    if (activeTab === 'reels') {
      items = allPosts.filter((p) => p.media_type === 'video');
    } else if (activeTab === 'tagged') {
      try {
        const res = await api.get(`/api/users/${encodeURIComponent(profileData.username)}/tagged`);
        items = res.posts || [];
      } catch (err) {
        gridSlot.appendChild(h('div', { className: 'empty-state' }, err.message));
        return;
      }
    } else if (activeTab === 'saved') {
      try {
        const [colRes, res] = await Promise.all([
          api.get('/api/users/collections'),
          api.get(
            `/api/users/${encodeURIComponent(profileData.username)}/saved${
              activeCollectionId ? `?collection_id=${activeCollectionId}` : ''
            }`
          ),
        ]);
        savedCollections = colRes.collections || [];
        items = res.posts || [];
      } catch (err) {
        gridSlot.appendChild(h('div', { className: 'empty-state' }, err.message));
        return;
      }
    }

    if (activeTab === 'saved') {
      const colBar = h('div', { className: 'chip-row', style: { padding: '8px 4px 10px' } });
      colBar.appendChild(
        h(
          'button',
          {
            type: 'button',
            className: `pill-tab${!activeCollectionId ? ' active' : ''}`,
            onClick: () => {
              activeCollectionId = null;
              renderTabGrid(gridSlot);
            },
          },
          'All Saved'
        )
      );
      for (const col of savedCollections) {
        colBar.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: `pill-tab${activeCollectionId === col.id ? ' active' : ''}`,
              onClick: () => {
                activeCollectionId = col.id;
                renderTabGrid(gridSlot);
              },
            },
            `${col.name} (${col.items_count || 0})`
          )
        );
      }
      gridSlot.appendChild(colBar);
    }

    if (!items.length) {
      gridSlot.appendChild(
        h(
          'div',
          { className: 'empty-state' },
          icons.camera(36),
          h(
            'h3',
            {},
            activeTab === 'saved'
              ? 'No saved posts yet'
              : activeTab === 'tagged'
              ? 'No tagged posts yet'
              : activeTab === 'reels'
              ? 'No reels yet'
              : 'No posts yet'
          )
        )
      );
      return;
    }

    const grid = h('div', { className: 'media-grid' });
    const reelItems = items.filter((p) => p.media_type === 'video');
    for (const post of items) {
      const isMulti = Array.isArray(post.media) && post.media.length > 1;
      const mediaEl =
        post.media_type === 'video'
          ? h('video', { src: resolveUrl(post.media_url), muted: true, playsInline: true, preload: 'metadata' })
          : h('img', { src: resolveUrl(post.media_url), alt: post.caption || 'Post', loading: 'lazy' });

      const topBadge =
        post.media_type === 'video'
          ? h('span', { className: 'grid-badge-top' }, icons.reels(false, 18))
          : isMulti
          ? h('span', { className: 'grid-badge-top' }, icons.carousel(18))
          : null;
      const pinBadge =
        post.is_pinned && activeTab === 'posts'
          ? h('span', { className: 'grid-badge-top', style: { right: 'auto', left: '6px' }, title: 'Pinned' }, icons.pin(15))
          : null;

      grid.appendChild(
        h(
          'button',
          {
            type: 'button',
            className: 'grid-tile',
            onClick: () =>
              openPostOrReel(post, {
                onDeleted: () => loadProfile(),
                reelList: reelItems,
              }),
          },
          mediaEl,
          topBadge,
          pinBadge,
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
  }

  function renderProfile() {
    container.innerHTML = '';
    const u = profileData;

    const followersCountNode = h('span', { className: 'stat-num' }, formatCount(u.followers_count));

    const headerActions = h('div', { className: 'profile-actions-row' });
    if (u.is_self) {
      headerActions.append(
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            style: { flex: 1 },
            onClick: () =>
              openEditProfileModal(u, {
                onUpdated: (updated) => {
                  if (updated.username !== u.username) {
                    navigate(`/profile/${encodeURIComponent(updated.username)}`, { replace: true });
                  } else {
                    loadProfile();
                  }
                },
              }),
          },
          'Edit profile'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            style: { flex: 1 },
            onClick: async () => {
              const url = `${window.location.origin}/profile/${encodeURIComponent(u.username)}`;
              try {
                if (navigator.share) {
                  await navigator.share({ title: `${u.username} on PixGram`, url });
                } else {
                  await navigator.clipboard.writeText(url);
                  showToast('Profile link copied');
                }
              } catch {
                // cancelled
              }
            },
          },
          'Share profile'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            title: 'Toggle Theme',
            onClick: toggleTheme,
          },
          store.theme === 'dark' ? icons.sun(16) : icons.moon(16)
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            title: 'Log out',
            onClick: async () => {
              await api.post('/api/auth/logout');
              setAuthData({ user: null, badges: { unread_notifications: 0, unread_messages: 0 } });
              navigate('/login', { replace: true });
            },
          },
          icons.logout(16)
        )
      );
    } else {
      const followLabel = () =>
        u.is_following ? 'Following' : u.has_pending_request ? 'Requested' : 'Follow';

      const followBtn = h(
        'button',
        {
          type: 'button',
          className: `btn btn-sm ${u.is_following || u.has_pending_request ? 'btn-secondary' : 'btn-primary'}`,
          style: { flex: 1 },
          onClick: async () => {
            try {
              const active = u.is_following || u.has_pending_request;
              const res = active
                ? await api.del(`/api/users/${encodeURIComponent(u.username)}/follow`)
                : await api.post(`/api/users/${encodeURIComponent(u.username)}/follow`);
              u.is_following = res.is_following;
              u.has_pending_request = Boolean(res.has_pending_request);
              u.followers_count = res.followers_count;
              followBtn.textContent = followLabel();
              followBtn.className = `btn btn-sm ${u.is_following || u.has_pending_request ? 'btn-secondary' : 'btn-primary'}`;
              followersCountNode.textContent = formatCount(u.followers_count);
              if (u.is_following && !u.can_view_posts) loadProfile();
            } catch (err) {
              showToast(err.message, true);
            }
          },
        },
        followLabel()
      );

      headerActions.append(
        followBtn,
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            style: { flex: 1 },
            onClick: () => openMessagesWith(u.username),
          },
          'Message'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            title: 'Video Call',
            onClick: () => startCall(u, 'video'),
          },
          icons.videoCall(18)
        ),
        store.user
          ? h(
              'button',
              {
                type: 'button',
                className: `btn btn-sm ${u.is_close_friend ? 'btn-primary' : 'btn-secondary'}`,
                title: 'Close Friend',
                onClick: async (e) => {
                  const b = e.currentTarget;
                  if (u.is_close_friend) {
                    await api.del(`/api/users/close-friends/${encodeURIComponent(u.username)}`);
                    u.is_close_friend = false;
                  } else {
                    await api.post(`/api/users/close-friends/${encodeURIComponent(u.username)}`);
                    u.is_close_friend = true;
                  }
                  b.className = `btn btn-sm ${u.is_close_friend ? 'btn-primary' : 'btn-secondary'}`;
                  showToast(u.is_close_friend ? 'Added to Close Friends ★' : 'Removed from Close Friends');
                },
              },
              icons.star(Boolean(u.is_close_friend), 16)
            )
          : null
      );
    }

    const safeWeb = safeExternalUrl(u.website);
    const hasStory = userStoryGroups.length > 0;
    const avatarBtn = h(
      'button',
      {
        type: 'button',
        onClick: () => {
          if (hasStory) {
            openStoryViewer(userStoryGroups, 0, { onUpdate: loadProfile });
          }
        },
      },
      renderAvatar(u.avatar_url, 84, {
        ring: hasStory,
        seen: hasStory && !userStoryGroups[0].has_unseen,
      })
    );

    const card = h(
      'div',
      { className: 'profile-card' },
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' } },
        h(
          'div',
          { style: { fontSize: '20px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '6px' } },
          u.is_private ? icons.lock(16) : null,
          u.username,
          u.is_verified ? renderVerifiedBadge() : null
        ),
        u.is_self
          ? h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '4px' } },
              h(
                'button',
                {
                  type: 'button',
                  className: 'icon-btn',
                  title: 'My QR Code',
                  onClick: () => openQrProfileModal(u),
                },
                icons.qr(19)
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-secondary btn-sm',
                  style: { color: 'var(--danger)' },
                  onClick: async () => {
                    await api.post('/api/auth/logout');
                    setAuthData({ user: null, badges: { unread_notifications: 0, unread_messages: 0 } });
                    navigate('/login', { replace: true });
                  },
                },
                icons.logout(15),
                'Log out'
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'icon-btn',
                  title: 'Main Menu & Settings',
                  onClick: () => openMainMenuModal({ onPrivacyChanged: loadProfile }),
                },
                icons.menu(22)
              )
            )
          : store.user
          ? h(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-sm',
                style: { color: u.is_blocked ? 'var(--accent)' : 'var(--danger)' },
                onClick: async () => {
                  if (u.is_blocked) {
                    await api.del(`/api/users/${encodeURIComponent(u.username)}/block`);
                    showToast(`Unblocked @${u.username}`);
                  } else {
                    await api.post(`/api/users/${encodeURIComponent(u.username)}/block`);
                    showToast(`Blocked @${u.username}`);
                  }
                  loadProfile();
                },
              },
              icons.block(14),
              u.is_blocked ? 'Unblock' : 'Block'
            )
          : null
      ),
      h(
        'div',
        { className: 'profile-top' },
        avatarBtn,
        h(
          'div',
          { className: 'profile-stats' },
          h(
            'div',
            { className: 'stat-item' },
            h('span', { className: 'stat-num' }, formatCount(u.posts_count)),
            h('span', { className: 'stat-label' }, 'posts')
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'stat-item',
              onClick: () => openFollowListModal(u.username, 'followers', { onFollowChange: loadProfile }),
            },
            followersCountNode,
            h('span', { className: 'stat-label' }, 'followers')
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'stat-item',
              onClick: () => openFollowListModal(u.username, 'following', { onFollowChange: loadProfile }),
            },
            h('span', { className: 'stat-num' }, formatCount(u.following_count)),
            h('span', { className: 'stat-label' }, 'following')
          )
        )
      ),
      h(
        'div',
        { className: 'profile-bio-block' },
        u.full_name ? h('div', { className: 'profile-fullname' }, u.full_name) : null,
        u.bio ? h('div', { className: 'profile-bio-text' }, u.bio) : null,
        safeWeb
          ? h(
              'a',
              {
                href: safeWeb,
                target: '_blank',
                rel: 'noopener noreferrer',
                className: 'profile-website',
              },
              u.website
            )
          : null
      ),
      headerActions
    );

    // Highlights Row
    let highlightsRow = null;
    if (highlights.length > 0 || u.is_self) {
      highlightsRow = h('div', { className: 'highlights-row' });

      if (u.is_self) {
        highlightsRow.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: 'highlight-item',
              onClick: () => openCreateHighlightModal({ onCreated: loadProfile }),
            },
            h('div', { className: 'highlight-ring', style: { fontSize: '26px', fontWeight: 300 } }, '+'),
            h('span', { className: 'story-label' }, 'New')
          )
        );
      }

      highlights.forEach((hl) => {
        const hlGroup = {
          user: {
            id: u.id,
            username: u.username,
            full_name: u.full_name,
            avatar_url: u.avatar_url,
            is_verified: u.is_verified,
          },
          has_unseen: false,
          stories: (hl.items || []).map((it) => ({
            id: it.id,
            user_id: u.id,
            media_url: it.media_url,
            media_type: it.media_type,
            caption_text: it.caption_text || hl.title,
            created_at: it.created_at,
            is_viewed: true,
          })),
        };

        highlightsRow.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: 'highlight-item',
              onClick: () => {
                if (hlGroup.stories.length > 0) {
                  openStoryViewer([hlGroup], 0, { isHighlight: true });
                }
              },
            },
            h(
              'div',
              { className: 'highlight-ring' },
              hl.cover_url.endsWith('.mp4') || hl.cover_url.endsWith('.webm')
                ? h('video', { src: resolveUrl(hl.cover_url), muted: true })
                : h('img', { src: resolveUrl(hl.cover_url), alt: hl.title })
            ),
            h('span', { className: 'story-label' }, hl.title)
          )
        );
      });
    }

    const gridSlot = h('div');
    const tabsBar = h('div', { className: 'profile-tabs' });
    tabsBar.style.gridTemplateColumns = u.is_self ? 'repeat(4, 1fr)' : 'repeat(3, 1fr)';

    const tabs = [
      { id: 'posts', label: 'Posts', icon: icons.grid(20) },
      { id: 'reels', label: 'Reels', icon: icons.reels(false, 20) },
      { id: 'tagged', label: 'Tagged', icon: icons.tagUser(20) },
    ];
    if (u.is_self) {
      tabs.push({ id: 'saved', label: 'Saved', icon: icons.bookmark(false, 20) });
    }

    for (const t of tabs) {
      tabsBar.appendChild(
        h(
          'button',
          {
            type: 'button',
            className: `profile-tab-btn${activeTab === t.id ? ' active' : ''}`,
            ariaLabel: t.label,
            onClick: () => {
              activeTab = t.id;
              renderProfile();
            },
          },
          t.icon
        )
      );
    }

    if (!u.can_view_posts) {
      container.append(
        card,
        h(
          'div',
          { className: 'private-lock-card' },
          icons.lock(40),
          h('h3', { style: { margin: '12px 0 4px' } }, 'This account is private'),
          h('p', { className: 'user-row-sub' }, 'Follow this account to see their photos, reels, and highlights.')
        )
      );
      return;
    }

    container.append(card, highlightsRow, tabsBar, gridSlot);
    renderTabGrid(gridSlot);
  }

  loadProfile();
  return container;
}
