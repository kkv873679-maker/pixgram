import { api } from '../api.js';
import { resolveUrl } from '../config.js';
import { icons } from '../icons.js';
import { navigate, openProfile, store } from '../state.js';
import { formatCount, h, renderAvatar, renderVerifiedBadge, showToast } from '../utils.js';
import { closeModal, createModalShell } from './modals.js';
import { claimAudioFocus, renderMusicCover, setupTrackAudio } from './musicPicker.js';
import { openPostOrReel } from './postDetailModal.js';
import { openStoryViewer } from './storyViewer.js';

export async function openAudioPageModal(music) {
  if (!music?.url && !music?.title) return;
  let audio = music.url ? setupTrackAudio(music.url, music.start || 0) : null;
  let isPlaying = false;

  const playBtn = h(
    'button',
    {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      onClick: () => {
        if (!audio) return;
        if (audio.paused) {
          claimAudioFocus(audio);
          audio
            .play()
            .then(() => {
              isPlaying = true;
              playBtn.textContent = '❚❚ Pause Audio';
            })
            .catch(() => {});
        } else {
          audio.pause();
          isPlaying = false;
          playBtn.textContent = '▶ Preview Audio';
        }
      },
    },
    '▶ Preview Audio'
  );

  const body = h(
    'div',
    {},
    h(
      'div',
      { className: 'music-trim-hero' },
      renderMusicCover(music.cover, 72),
      h(
        'div',
        { style: { minWidth: 0, flex: 1 } },
        h('div', { style: { fontWeight: 700, fontSize: '16px' } }, music.title || 'Audio'),
        h('div', { className: 'user-row-sub', style: { marginBottom: '8px' } }, music.artist || 'Original Audio'),
        h(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          music.url ? playBtn : null,
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              onClick: () => {
                if (audio) audio.pause();
                store.pendingAudio = { ...music };
                closeModal();
                navigate('/create');
                showToast(`Using "${music.title}"`);
              },
            },
            icons.music(14),
            'Use Audio'
          )
        )
      )
    )
  );

  const countLabel = h('div', { className: 'user-row-sub', style: { marginBottom: '8px' } }, 'Loading posts with this audio...');
  const grid = h('div', { className: 'media-grid' });
  body.append(countLabel, grid);

  createModalShell('Audio', body);

  try {
    const qs = new URLSearchParams();
    if (music.url) qs.set('url', music.url);
    else qs.set('title', music.title);
    const res = await api.get(`/api/posts/audio?${qs.toString()}`);
    const posts = res.posts || [];
    const reelItems = posts.filter((x) => x.media_type === 'video');
    countLabel.textContent = `${formatCount(posts.length)} ${posts.length === 1 ? 'post' : 'posts'} using this audio`;
    for (const p of posts) {
      grid.appendChild(
        h(
          'button',
          {
            type: 'button',
            className: 'grid-tile',
            onClick: () => openPostOrReel(p, { reelList: reelItems }),
          },
          p.media_type === 'video'
            ? h('video', { src: resolveUrl(p.media_url), muted: true, preload: 'metadata' })
            : h('img', { src: resolveUrl(p.media_url), alt: 'Audio post', loading: 'lazy' }),
          p.media_type === 'video' ? h('span', { className: 'grid-badge-top' }, icons.reels(false, 16)) : null
        )
      );
    }
  } catch (err) {
    countLabel.textContent = err.message;
  }

  // Stop audio cleanly if modal closes
  const timer = setInterval(() => {
    if (!body.isConnected) {
      clearInterval(timer);
      if (audio) audio.pause();
    }
  }, 500);
}

export function openQrProfileModal(user) {
  const url = `${window.location.origin}/profile/${encodeURIComponent(user.username)}`;
  const themes = [
    ['Insta Sunset', 'linear-gradient(135deg, #833ab4, #fd1d1d 55%, #fcb045)'],
    ['Ocean Neon', 'linear-gradient(135deg, #0095f6, #00f2fe)'],
    ['Midnight', 'linear-gradient(135deg, #1f2937, #000000)'],
  ];
  let themeIdx = 0;

  const canvas = h('canvas', { width: 180, height: 180, style: { borderRadius: '12px', background: '#fff' } });
  const c = canvas.getContext('2d');
  c.fillStyle = '#fff';
  c.fillRect(0, 0, 180, 180);
  c.fillStyle = '#111';

  const cell = 6;
  const n = 25;
  const off = 15;
  const drawFinder = (rx, ry) => {
    c.fillRect(off + rx * cell, off + ry * cell, 7 * cell, 7 * cell);
    c.fillStyle = '#fff';
    c.fillRect(off + (rx + 1) * cell, off + (ry + 1) * cell, 5 * cell, 5 * cell);
    c.fillStyle = '#111';
    c.fillRect(off + (rx + 2) * cell, off + (ry + 2) * cell, 3 * cell, 3 * cell);
  };
  drawFinder(0, 0);
  drawFinder(n - 7, 0);
  drawFinder(0, n - 7);

  let hash = 2166136261;
  for (let i = 0; i < url.length; i += 1) {
    hash ^= url.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  for (let y = 0; y < n; y += 1) {
    for (let x = 0; x < n; x += 1) {
      const inFinder = (x < 8 && y < 8) || (x >= n - 8 && y < 8) || (x < 8 && y >= n - 8);
      if (inFinder) continue;
      hash = Math.imul(hash ^ (x * 31 + y * 17), 16777619);
      if ((hash >>> 0) % 2 === 0) {
        c.fillRect(off + x * cell, off + y * cell, cell - 1, cell - 1);
      }
    }
  }

  const card = h(
    'div',
    { className: 'qr-card', style: { background: themes[0][1] } },
    h(
      'div',
      { className: 'qr-inner' },
      canvas,
      h('div', { style: { fontWeight: 800, fontSize: '18px', marginTop: '10px', color: '#111' } }, `@${user.username}`),
      h('div', { style: { fontSize: '11px', color: '#666' } }, 'Scan or share PixGram link')
    )
  );

  const body = h(
    'div',
    {},
    card,
    h(
      'div',
      { style: { display: 'flex', gap: '8px', marginTop: '12px' } },
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-secondary',
          style: { flex: 1 },
          onClick: () => {
            themeIdx = (themeIdx + 1) % themes.length;
            card.style.background = themes[themeIdx][1];
          },
        },
        themes[themeIdx][0].split(' ')[0],
        ' Style'
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary',
          style: { flex: 1 },
          onClick: async () => {
            try {
              if (navigator.share) await navigator.share({ title: `@${user.username} on PixGram`, url });
              else {
                await navigator.clipboard.writeText(url);
                showToast('Profile link copied');
              }
            } catch {
              // ignore
            }
          },
        },
        'Share Link'
      )
    )
  );

  createModalShell('QR Code', body);
}

export async function openCloseFriendsModal() {
  const searchInput = h('input', {
    type: 'search',
    className: 'input',
    placeholder: 'Search accounts to add to Close Friends...',
    style: { marginBottom: '10px' },
  });
  const list = h('div', {}, h('p', { className: 'user-row-sub' }, 'Loading...'));
  const body = h('div', {}, searchInput, list);
  createModalShell('Close Friends ★', body);

  async function renderList(q = '') {
    try {
      const [cfRes, sRes] = await Promise.all([
        api.get('/api/users/close-friends'),
        q ? api.get(`/api/users/search?q=${encodeURIComponent(q)}&limit=15`) : Promise.resolve({ users: [] }),
      ]);
      const cfSet = new Set((cfRes.users || []).map((u) => u.username.toLowerCase()));
      const items = q
        ? (sRes.users || []).filter((u) => !u.is_self)
        : cfRes.users || [];

      list.innerHTML = '';
      if (!items.length) {
        list.appendChild(
          h('div', { className: 'empty-state' }, q ? 'No matching users' : 'No Close Friends yet. Search above to add people for green-ring Stories!')
        );
        return;
      }

      for (const u of items) {
        let isCf = cfSet.has(u.username.toLowerCase());
        const btn = h(
          'button',
          {
            type: 'button',
            className: `btn btn-sm ${isCf ? 'btn-primary' : 'btn-secondary'}`,
            onClick: async () => {
              try {
                if (isCf) {
                  await api.del(`/api/users/close-friends/${encodeURIComponent(u.username)}`);
                  isCf = false;
                } else {
                  await api.post(`/api/users/close-friends/${encodeURIComponent(u.username)}`);
                  isCf = true;
                }
                btn.textContent = isCf ? 'Added ★' : 'Add';
                btn.className = `btn btn-sm ${isCf ? 'btn-primary' : 'btn-secondary'}`;
              } catch (err) {
                showToast(err.message, true);
              }
            },
          },
          isCf ? 'Added ★' : 'Add'
        );
        list.appendChild(
          h(
            'div',
            { className: 'user-row' },
            h(
              'div',
              { className: 'user-row-left' },
              renderAvatar(u.avatar_url, 38),
              h('span', { style: { fontWeight: 700 } }, u.username, u.is_verified ? renderVerifiedBadge() : null)
            ),
            btn
          )
        );
      }
    } catch (err) {
      list.innerHTML = '';
      list.appendChild(h('p', { className: 'user-row-sub' }, err.message));
    }
  }

  let t;
  searchInput.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(() => renderList(searchInput.value.trim()), 200);
  });
  await renderList('');
}

export async function openBlockedUsersModal() {
  const list = h('div', {}, h('p', { className: 'user-row-sub' }, 'Loading...'));
  createModalShell('Blocked Accounts', list);
  try {
    const res = await api.get('/api/users/blocked');
    list.innerHTML = '';
    if (!res.users?.length) {
      list.appendChild(h('div', { className: 'empty-state' }, 'You have not blocked anyone.'));
      return;
    }
    for (const u of res.users) {
      const btn = h(
        'button',
        {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          onClick: async () => {
            await api.del(`/api/users/${encodeURIComponent(u.username)}/block`);
            showToast(`Unblocked @${u.username}`);
            btn.closest('.user-row')?.remove();
          },
        },
        'Unblock'
      );
      list.appendChild(
        h(
          'div',
          { className: 'user-row' },
          h('div', { className: 'user-row-left' }, renderAvatar(u.avatar_url, 38), h('strong', {}, u.username)),
          btn
        )
      );
    }
  } catch (err) {
    list.textContent = err?.message || 'Failed to load list';
  }
}

export async function openInsightsModal() {
  const body = h('div', {}, h('p', { className: 'user-row-sub' }, 'Loading Insights...'));
  createModalShell('Professional Dashboard • Insights', body);
  try {
    const res = await api.get('/api/users/insights');
    const ins = res.insights || {};
    body.innerHTML = '';
    const grid = h(
      'div',
      { className: 'insights-grid' },
      ...[
        ['Total Views', formatCount(ins.total_views)],
        ['Followers', formatCount(ins.followers_count)],
        ['Total Likes', formatCount(ins.total_likes)],
        ['Comments', formatCount(ins.total_comments)],
        ['Posts', formatCount(ins.posts_count)],
        ['Reels', formatCount(ins.reels_count)],
      ].map(([lbl, val]) =>
        h('div', { className: 'insight-card' }, h('strong', { style: { fontSize: '20px' } }, val), h('span', { className: 'user-row-sub' }, lbl))
      )
    );
    body.appendChild(grid);
    if (res.top_posts?.length) {
      body.appendChild(h('h4', { style: { margin: '14px 0 8px' } }, 'Top Content'));
      const topGrid = h('div', { className: 'media-grid' });
      const topReels = res.top_posts.filter((x) => x.media_type === 'video');
      for (const p of res.top_posts) {
        topGrid.appendChild(
          h(
            'button',
            { type: 'button', className: 'grid-tile', onClick: () => openPostOrReel(p, { reelList: topReels }) },
            p.media_type === 'video'
              ? h('video', { src: resolveUrl(p.media_url), muted: true })
              : h('img', { src: resolveUrl(p.media_url), alt: 'Top post' }),
            h('div', { className: 'grid-tile-overlay', style: { opacity: 1, fontSize: '12px' } }, `👁 ${formatCount(p.views_count)} • ♥ ${formatCount(p.likes_count)}`)
          )
        );
      }
      body.appendChild(topGrid);
    }
  } catch (err) {
    body.textContent = err.message;
  }
}

export async function openArchiveModal({ onRestore } = {}) {
  let tab = 'posts';
  const wrap = h('div', {});
  createModalShell('Archive', wrap);

  async function render() {
    wrap.innerHTML = '';
    wrap.appendChild(
      h(
        'div',
        { style: { display: 'flex', gap: '8px', marginBottom: '12px' } },
        h(
          'button',
          {
            type: 'button',
            className: `pill-tab${tab === 'posts' ? ' active' : ''}`,
            style: { flex: 1 },
            onClick: () => { tab = 'posts'; render(); },
          },
          'Posts Archive'
        ),
        h(
          'button',
          {
            type: 'button',
            className: `pill-tab${tab === 'stories' ? ' active' : ''}`,
            style: { flex: 1 },
            onClick: () => { tab = 'stories'; render(); },
          },
          'Stories Archive'
        )
      )
    );

    const gridSlot = h('div', {}, h('p', { className: 'user-row-sub' }, 'Loading...'));
    wrap.appendChild(gridSlot);

    try {
      if (tab === 'posts') {
        const res = await api.get('/api/posts/archive');
        gridSlot.innerHTML = '';
        if (!res.posts?.length) {
          gridSlot.appendChild(h('div', { className: 'empty-state' }, 'No archived posts.'));
          return;
        }
        const g = h('div', { className: 'media-grid' });
        for (const p of res.posts) {
          g.appendChild(
            h(
              'div',
              { className: 'grid-tile', style: { position: 'relative' } },
              p.media_type === 'video'
                ? h('video', { src: resolveUrl(p.media_url), muted: true })
                : h('img', { src: resolveUrl(p.media_url), alt: 'Archived' }),
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-primary btn-sm',
                  style: { position: 'absolute', bottom: '6px', left: '6px', right: '6px', padding: '4px', fontSize: '11px' },
                  onClick: async () => {
                    await api.put(`/api/posts/${p.id}`, { is_archived: false });
                    showToast('Restored to Profile');
                    if (onRestore) onRestore();
                    render();
                  },
                },
                'Show on Profile'
              )
            )
          );
        }
        gridSlot.appendChild(g);
      } else {
        const res = await api.get('/api/stories/archive');
        gridSlot.innerHTML = '';
        if (!res.stories?.length) {
          gridSlot.appendChild(h('div', { className: 'empty-state' }, 'No past stories yet.'));
          return;
        }
        const g = h('div', { className: 'media-grid' });
        res.stories.forEach((s, idx) => {
          g.appendChild(
            h(
              'button',
              {
                type: 'button',
                className: 'grid-tile',
                onClick: () => {
                  const group = {
                    user: {
                      id: store.user.id,
                      username: store.user.username,
                      full_name: store.user.full_name,
                      avatar_url: store.user.avatar_url,
                      is_verified: store.user.is_verified,
                    },
                    has_unseen: false,
                    stories: res.stories,
                  };
                  closeModal();
                  openStoryViewer([group], 0, { isHighlight: true });
                },
              },
              s.media_type === 'video'
                ? h('video', { src: resolveUrl(s.media_url), muted: true })
                : h('img', { src: resolveUrl(s.media_url), alt: 'Archived story' }),
              h('span', { className: 'grid-badge-top', style: { fontSize: '10px', background: 'rgba(0,0,0,0.6)', padding: '2px 5px', borderRadius: '6px' } }, new Date(s.created_at).toLocaleDateString())
            )
          );
        });
        gridSlot.appendChild(g);
      }
    } catch (err) {
      gridSlot.textContent = err.message;
    }
  }

  await render();
}

export async function openSaveToCollectionModal(post) {
  const list = h('div', {}, h('p', { className: 'user-row-sub' }, 'Loading collections...'));
  const nameInput = h('input', {
    type: 'text',
    className: 'input',
    placeholder: 'New collection name (e.g. Recipes, Reels)...',
    maxLength: 40,
  });
  const form = h(
    'form',
    {
      style: { display: 'flex', gap: '8px' },
      onSubmit: async (e) => {
        e.preventDefault();
        const name = nameInput.value.trim();
        if (!name) return;
        try {
          const res = await api.post('/api/users/collections', { name });
          nameInput.value = '';
          await api.post(`/api/posts/${post.id}/save`, { collection_id: res.collection.id });
          post.is_saved = true;
          closeModal();
          showToast(`Saved to "${name}"`);
        } catch (err) {
          showToast(err.message, true);
        }
      },
    },
    nameInput,
    h('button', { type: 'submit', className: 'btn btn-primary btn-sm' }, 'Create')
  );

  createModalShell('Save to Collection', list, form);

  try {
    const res = await api.get('/api/users/collections');
    list.innerHTML = '';
    if (!res.collections?.length) {
      list.appendChild(h('div', { className: 'empty-state' }, 'Create a collection folder below!'));
      return;
    }
    for (const col of res.collections) {
      list.appendChild(
        h(
          'button',
          {
            type: 'button',
            className: 'menu-item-btn',
            onClick: async () => {
              await api.post(`/api/posts/${post.id}/save`, { collection_id: col.id });
              post.is_saved = true;
              closeModal();
              showToast(`Saved to "${col.name}"`);
            },
          },
          h('span', { className: 'menu-item-left' }, icons.bookmark(true, 18), col.name),
          h('span', { className: 'user-row-sub' }, `${col.items_count || 0} items`)
        )
      );
    }
  } catch (err) {
    list.textContent = err.message;
  }
}
