import { api } from '../api.js';
import { resolveUrl } from '../config.js';
import { icons } from '../icons.js';
import { applyTheme, navigate, openProfile, refreshSession, setAuthData, store } from '../state.js';
import {
  formatRelativeTime,
  h,
  renderAvatar,
  renderVerifiedBadge,
  showToast,
} from '../utils.js';

let activeCleanup = null;

export function closeModal() {
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
  const root = document.getElementById('modal-root');
  if (root) root.innerHTML = '';
}

export function createModalShell(title, bodyNode, footerNode = null) {
  closeModal();
  const root = document.getElementById('modal-root');
  const panel = h(
    'div',
    {
      className: 'modal-panel',
      onClick: (e) => e.stopPropagation(),
    },
    h(
      'div',
      { className: 'modal-header' },
      h('span', {}, title),
      h(
        'button',
        { type: 'button', className: 'icon-btn', onClick: closeModal, ariaLabel: 'Close modal' },
        icons.close(20)
      )
    ),
    h('div', { className: 'modal-body' }, bodyNode),
    footerNode ? h('div', { className: 'modal-footer' }, footerNode) : null
  );

  const backdrop = h(
    'div',
    { className: 'modal-backdrop', onClick: closeModal },
    panel
  );

  const onKey = (e) => {
    if (e.key === 'Escape') closeModal();
  };
  document.addEventListener('keydown', onKey);
  activeCleanup = () => document.removeEventListener('keydown', onKey);

  root.appendChild(backdrop);
  return { panel, close: closeModal };
}

export async function openCommentsModal(post, { onCountChange } = {}) {
  const listWrap = h('div', {}, h('p', { className: 'user-row-sub' }, 'Loading comments...'));
  const input = h('input', {
    type: 'text',
    className: 'input',
    placeholder: 'Add a comment...',
    maxLength: 500,
  });
  const submitBtn = h('button', { type: 'submit', className: 'btn btn-primary btn-sm' }, 'Post');

  const form = h(
    'form',
    {
      style: { display: 'flex', gap: '8px' },
      onSubmit: async (e) => {
        e.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        submitBtn.disabled = true;
        try {
          const data = await api.post(`/api/posts/${post.id}/comments`, { text });
          input.value = '';
          post.comments_count = data.comments_count;
          if (onCountChange) onCountChange(data.comments_count);
          await loadComments();
        } catch (err) {
          showToast(err.message, true);
        } finally {
          submitBtn.disabled = false;
        }
      },
    },
    input,
    submitBtn
  );

  createModalShell('Comments', listWrap, form);

  async function loadComments() {
    try {
      const data = await api.get(`/api/posts/${post.id}/comments`);
      listWrap.innerHTML = '';
      if (!data.comments.length) {
        listWrap.appendChild(
          h('div', { className: 'empty-state' }, 'No comments yet. Be the first to reply!')
        );
        return;
      }

      for (const c of data.comments) {
        const canDelete = store.user && (c.user_id === store.user.id || post.user_id === store.user.id);
        const row = h(
          'div',
          { className: 'user-row', style: { alignItems: 'flex-start' } },
          h(
            'div',
            { className: 'user-row-left', style: { alignItems: 'flex-start' } },
            h(
              'button',
              {
                type: 'button',
                onClick: () => {
                  closeModal();
                  openProfile(c.username);
                },
              },
              renderAvatar(c.avatar_url, 32)
            ),
            h(
              'div',
              { style: { minWidth: 0, flex: 1 } },
              h(
                'div',
                {},
                h(
                  'button',
                  {
                    type: 'button',
                    style: { fontWeight: 700, marginRight: '6px' },
                    onClick: () => {
                      closeModal();
                      openProfile(c.username);
                    },
                  },
                  c.username,
                  c.is_verified ? renderVerifiedBadge() : null
                ),
                h('span', { style: { wordBreak: 'break-word' } }, c.text)
              ),
              h('div', { className: 'post-time' }, formatRelativeTime(c.created_at))
            )
          ),
          canDelete
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'icon-btn',
                  title: 'Delete comment',
                  onClick: async () => {
                    try {
                      const res = await api.del(`/api/comments/${c.id}`);
                      post.comments_count = res.comments_count;
                      if (onCountChange) onCountChange(res.comments_count);
                      await loadComments();
                    } catch (err) {
                      showToast(err.message, true);
                    }
                  },
                },
                icons.trash(16)
              )
            : null
        );
        listWrap.appendChild(row);
      }
    } catch (err) {
      listWrap.innerHTML = '';
      listWrap.appendChild(h('p', { className: 'user-row-sub' }, err.message));
    }
  }

  await loadComments();
}

export async function openSharePostModal(post) {
  const noteInput = h('input', {
    type: 'text',
    className: 'input',
    placeholder: 'Write a message (optional)...',
    maxLength: 500,
    style: { marginBottom: '10px' },
  });
  const searchInput = h('input', {
    type: 'search',
    className: 'input',
    placeholder: 'Search people to send to...',
    style: { marginBottom: '10px' },
  });
  const usersList = h('div', {}, h('p', { className: 'user-row-sub' }, 'Loading users...'));

  const body = h('div', {}, noteInput, searchInput, usersList);
  createModalShell('Share to Direct Message', body);

  async function searchUsers(q) {
    try {
      const data = await api.get(`/api/users/search?q=${encodeURIComponent(q)}&limit=15`);
      usersList.innerHTML = '';
      const targets = data.users.filter((u) => !store.user || u.id !== store.user.id);
      if (!targets.length) {
        usersList.appendChild(h('p', { className: 'user-row-sub' }, 'No users found.'));
        return;
      }
      for (const u of targets) {
        const sendBtn = h(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            onClick: async () => {
              sendBtn.disabled = true;
              sendBtn.textContent = 'Sending...';
              try {
                await api.post(`/api/messages/with/${encodeURIComponent(u.username)}`, {
                  post_id: post.id,
                  text: noteInput.value.trim(),
                });
                sendBtn.textContent = 'Sent';
                sendBtn.className = 'btn btn-secondary btn-sm';
                showToast(`Sent to @${u.username}`);
              } catch (err) {
                sendBtn.disabled = false;
                sendBtn.textContent = 'Send';
                showToast(err.message, true);
              }
            },
          },
          'Send'
        );

        usersList.appendChild(
          h(
            'div',
            { className: 'user-row' },
            h(
              'div',
              { className: 'user-row-left' },
              renderAvatar(u.avatar_url, 38),
              h(
                'div',
                { style: { minWidth: 0 } },
                h('div', { style: { fontWeight: 700 } }, u.username, u.is_verified ? renderVerifiedBadge() : null),
                h('div', { className: 'user-row-sub' }, u.full_name)
              )
            ),
            sendBtn
          )
        );
      }
    } catch (err) {
      usersList.innerHTML = '';
      usersList.appendChild(h('p', { className: 'user-row-sub' }, err.message));
    }
  }

  let timer;
  searchInput.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => searchUsers(searchInput.value.trim()), 200);
  });

  await searchUsers('');
}

export async function openFollowListModal(username, mode, { onFollowChange } = {}) {
  const title = mode === 'followers' ? 'Followers' : 'Following';
  const list = h('div', {}, h('p', { className: 'user-row-sub' }, 'Loading...'));
  createModalShell(title, list);

  try {
    const data = await api.get(`/api/users/${encodeURIComponent(username)}/${mode}`);
    list.innerHTML = '';
    if (!data.users.length) {
      list.appendChild(h('div', { className: 'empty-state' }, `No ${mode} yet.`));
      return;
    }

    for (const u of data.users) {
      const followBtn = !u.is_self
        ? h(
            'button',
            {
              type: 'button',
              className: `btn btn-sm ${u.is_following ? 'btn-secondary' : 'btn-primary'}`,
              onClick: async () => {
                try {
                  const res = u.is_following
                    ? await api.del(`/api/users/${encodeURIComponent(u.username)}/follow`)
                    : await api.post(`/api/users/${encodeURIComponent(u.username)}/follow`);
                  u.is_following = res.is_following;
                  followBtn.textContent = u.is_following ? 'Following' : 'Follow';
                  followBtn.className = `btn btn-sm ${u.is_following ? 'btn-secondary' : 'btn-primary'}`;
                  if (onFollowChange) onFollowChange();
                } catch (err) {
                  showToast(err.message, true);
                }
              },
            },
            u.is_following ? 'Following' : 'Follow'
          )
        : null;

      list.appendChild(
        h(
          'div',
          { className: 'user-row' },
          h(
            'button',
            {
              type: 'button',
              className: 'user-row-left',
              onClick: () => {
                closeModal();
                openProfile(u.username);
              },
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
  } catch (err) {
    list.innerHTML = '';
    list.appendChild(h('p', { className: 'user-row-sub' }, err.message));
  }
}

export function openEditProfileModal(profile, { onUpdated } = {}) {
  let selectedAvatarFile = null;
  const previewImg = h('img', {
    src: resolveUrl(profile.avatar_url || '/seed/avatar_default.png'),
    className: 'avatar-img',
    style: { width: '72px', height: '72px' },
    alt: 'Profile avatar preview',
  });

  const fileInput = h('input', {
    type: 'file',
    accept: 'image/jpeg,image/png,image/webp,image/gif',
    style: { display: 'none' },
    onChange: () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      selectedAvatarFile = f;
      previewImg.src = URL.createObjectURL(f);
    },
  });

  const usernameInput = h('input', { className: 'input', value: profile.username, maxLength: 30 });
  const fullNameInput = h('input', { className: 'input', value: profile.full_name, maxLength: 60 });
  const bioInput = h('textarea', { className: 'textarea', value: profile.bio || '', maxLength: 180 });
  const websiteInput = h('input', {
    className: 'input',
    value: profile.website || '',
    placeholder: 'example.com',
    maxLength: 120,
  });

  const saveBtn = h('button', { type: 'submit', className: 'btn btn-primary btn-full' }, 'Save Changes');

  const form = h(
    'form',
    {
      onSubmit: async (e) => {
        e.preventDefault();
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';
        try {
          const fd = new FormData();
          fd.append('username', usernameInput.value.trim());
          fd.append('full_name', fullNameInput.value.trim());
          fd.append('bio', bioInput.value.trim());
          fd.append('website', websiteInput.value.trim());
          if (selectedAvatarFile) {
            fd.append('avatar', selectedAvatarFile);
          }
          const data = await api.upload('/api/users/me', 'PUT', fd);
          await refreshSession();
          closeModal();
          showToast('Profile updated');
          if (onUpdated) onUpdated(data.user);
        } catch (err) {
          showToast(err.message, true);
        } finally {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Changes';
        }
      },
    },
    h(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: '14px', marginBottom: '16px' } },
      previewImg,
      h(
        'div',
        {},
        fileInput,
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            onClick: () => fileInput.click(),
          },
          'Change Photo'
        )
      )
    ),
    h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Name'), fullNameInput),
    h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Username'), usernameInput),
    h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Bio'), bioInput),
    h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Website'), websiteInput),
    saveBtn
  );

  createModalShell('Edit Profile', form);
}

export function openEditPostModal(post, { onUpdated } = {}) {
  const captionInput = h('textarea', {
    className: 'textarea',
    value: post.caption || '',
    placeholder: 'Edit caption...',
    maxLength: 2200,
  });
  const locationInput = h('input', {
    type: 'text',
    className: 'input',
    value: post.location || '',
    placeholder: 'Location',
    maxLength: 100,
  });
  const saveBtn = h('button', { type: 'submit', className: 'btn btn-primary btn-full' }, 'Save Changes');

  const form = h(
    'form',
    {
      onSubmit: async (e) => {
        e.preventDefault();
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';
        try {
          const res = await api.put(`/api/posts/${post.id}`, {
            caption: captionInput.value.trim(),
            location: locationInput.value.trim(),
          });
          closeModal();
          showToast('Post updated');
          if (onUpdated) onUpdated(res.post);
        } catch (err) {
          showToast(err.message, true);
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Changes';
        }
      },
    },
    h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Caption'), captionInput),
    h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Location'), locationInput),
    saveBtn
  );

  createModalShell('Edit Post', form);
}

export function openPostMenuModal(post, { onEdited, onDeleted } = {}) {
  const isOwner = store.user && store.user.id === post.user_id;
  const list = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });

  if (isOwner) {
    list.appendChild(
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-secondary btn-full',
          onClick: () => openEditPostModal(post, { onUpdated: onEdited }),
        },
        icons.edit(16),
        'Edit Caption & Location'
      )
    );
    list.appendChild(
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-danger btn-full',
          onClick: async () => {
            try {
              await api.del(`/api/posts/${post.id}`);
              closeModal();
              showToast('Post deleted');
              if (onDeleted) onDeleted(post.id);
            } catch (err) {
              showToast(err.message, true);
            }
          },
        },
        icons.trash(16),
        'Delete Post'
      )
    );
  }

  list.appendChild(
    h(
      'button',
      {
        type: 'button',
        className: 'btn btn-secondary btn-full',
        onClick: () => openSharePostModal(post),
      },
      icons.send(16),
      'Share to Direct Message'
    )
  );

  list.appendChild(
    h(
      'button',
      {
        type: 'button',
        className: 'btn btn-secondary btn-full',
        onClick: async () => {
          const url = `${window.location.origin}/?post=${post.id}`;
          try {
            await navigator.clipboard.writeText(url);
            showToast('Link copied');
          } catch {
            showToast(url);
          }
          closeModal();
        },
      },
      'Copy Link'
    )
  );

  createModalShell('Post Options', list);
}

export function openCreateHighlightModal({ onCreated } = {}) {
  let files = [];

  const titleInput = h('input', {
    type: 'text',
    className: 'input',
    placeholder: 'Highlight name (e.g. Travel, Favorites)',
    maxLength: 30,
    required: true,
  });

  const pickerInfo = h('div', { className: 'user-row-sub', style: { marginTop: '6px' } }, 'No files selected yet');
  const fileInput = h('input', {
    type: 'file',
    multiple: true,
    accept: 'image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime',
    style: { display: 'none' },
    onChange: () => {
      files = Array.from(fileInput.files || []).slice(0, 10);
      pickerInfo.textContent = files.length ? `${files.length} item(s) selected` : 'No files selected yet';
    },
  });

  const saveBtn = h('button', { type: 'submit', className: 'btn btn-primary btn-full' }, 'Create Highlight');

  const form = h(
    'form',
    {
      onSubmit: async (e) => {
        e.preventDefault();
        if (!files.length) {
          showToast('Please select at least 1 photo or video', true);
          return;
        }
        saveBtn.disabled = true;
        saveBtn.textContent = 'Creating...';
        try {
          const fd = new FormData();
          fd.append('title', titleInput.value.trim() || 'Highlights');
          for (const f of files) fd.append('media', f);
          await api.upload('/api/highlights', 'POST', fd);
          closeModal();
          showToast('Highlight added!');
          if (onCreated) onCreated();
        } catch (err) {
          showToast(err.message, true);
          saveBtn.disabled = false;
          saveBtn.textContent = 'Create Highlight';
        }
      },
    },
    h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Title'), titleInput),
    fileInput,
    h(
      'div',
      { className: 'field-group' },
      h(
        'button',
        { type: 'button', className: 'btn btn-secondary btn-full', onClick: () => fileInput.click() },
        icons.camera(18),
        'Choose Photos / Videos'
      ),
      pickerInfo
    ),
    saveBtn
  );

  createModalShell('New Story Highlight', form);
}

export function openMainMenuModal({ onPrivacyChanged } = {}) {
  const me = store.user;
  if (!me) return;

  let isPrivate = Boolean(me.is_private);

  const privacyLabel = h(
    'span',
    { className: 'btn btn-sm btn-secondary' },
    isPrivate ? 'Private (On)' : 'Public (Off)'
  );

  const themePills = h(
    'div',
    { style: { display: 'flex', gap: '6px' } },
    ...['light', 'dark', 'cyber'].map((mode) =>
      h(
        'button',
        {
          type: 'button',
          className: `pill-tab${store.theme === mode ? ' active' : ''}`,
          style: { textTransform: 'capitalize' },
          onClick: () => {
            applyTheme(mode);
            closeModal();
            openMainMenuModal({ onPrivacyChanged });
          },
        },
        mode === 'cyber' ? 'Cyber' : mode
      )
    )
  );

  const menu = h(
    'div',
    { className: 'menu-list' },
    h(
      'div',
      {
        className: 'user-row',
        style: {
          padding: '10px 12px',
          background: 'var(--surface-hover)',
          borderRadius: '12px',
          marginBottom: '8px',
        },
      },
      h(
        'div',
        { className: 'user-row-left' },
        renderAvatar(me.avatar_url, 40),
        h(
          'div',
          { style: { minWidth: 0 } },
          h('div', { style: { fontWeight: 700 } }, `@${me.username}`),
          h('div', { className: 'user-row-sub' }, me.email || me.full_name)
        )
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-danger btn-sm',
          onClick: async () => {
            await api.post('/api/auth/logout');
            closeModal();
            setAuthData({ user: null, badges: { unread_notifications: 0, unread_messages: 0 } });
            navigate('/login', { replace: true });
          },
        },
        icons.logout(15),
        'Log out'
      )
    ),
    h(
      'button',
      {
        type: 'button',
        className: 'menu-item-btn',
        onClick: () => {
          closeModal();
          navigate('/ai');
        },
      },
      h('span', { className: 'menu-item-left' }, icons.aiRing(20), 'Ask PixAI Assistant'),
      icons.chevronRight(16)
    ),
    h(
      'button',
      {
        type: 'button',
        className: 'menu-item-btn',
        onClick: () => {
          closeModal();
          navigate('/create');
        },
      },
      h('span', { className: 'menu-item-left' }, icons.plusSquare(20), 'Create Post, Reel or Story'),
      icons.chevronRight(16)
    ),
    h(
      'button',
      {
        type: 'button',
        className: 'menu-item-btn',
        onClick: () => {
          closeModal();
          navigate('/messages');
        },
      },
      h('span', { className: 'menu-item-left' }, icons.videoCall(20), 'Messages, Private Chat & Calls'),
      icons.chevronRight(16)
    ),
    h(
      'button',
      {
        type: 'button',
        className: 'menu-item-btn',
        onClick: async () => {
          const next = !isPrivate;
          try {
            const res = await api.put('/api/users/me', { is_private: next });
            isPrivate = Boolean(res.user.is_private);
            me.is_private = isPrivate;
            privacyLabel.textContent = isPrivate ? 'Private (On)' : 'Public (Off)';
            showToast(isPrivate ? 'Account switched to Private' : 'Account switched to Public');
            if (onPrivacyChanged) onPrivacyChanged(res.user);
          } catch (err) {
            showToast(err.message, true);
          }
        },
      },
      h('span', { className: 'menu-item-left' }, icons.lock(20), 'Account Privacy'),
      privacyLabel
    ),
    h(
      'div',
      { className: 'menu-item-btn', style: { cursor: 'default' } },
      h('span', { className: 'menu-item-left' }, icons.sparkles(20), 'Appearance'),
      themePills
    ),
    !window.PixGramNative
      ? h(
          'a',
          {
            href: resolveUrl('/PixGram-v5.apk'),
            download: 'PixGram-v5.apk',
            className: 'menu-item-btn',
          },
          h('span', { className: 'menu-item-left' }, icons.download(20), 'Download Android APK (v5)'),
          icons.chevronRight(16)
        )
      : null,
    store.deferredInstallPrompt
      ? h(
          'button',
          {
            type: 'button',
            className: 'menu-item-btn',
            onClick: async () => {
              const p = store.deferredInstallPrompt;
              if (!p) return;
              p.prompt();
              await p.userChoice;
              store.deferredInstallPrompt = null;
              closeModal();
            },
          },
          h('span', { className: 'menu-item-left' }, icons.download(20), 'Install PixGram App'),
          icons.chevronRight(16)
        )
      : null
  );

  createModalShell('Main Menu & Settings', menu);
}
