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
import {
  openArchiveModal,
  openBlockedUsersModal,
  openCloseFriendsModal,
  openInsightsModal,
  openQrProfileModal,
  openSaveToCollectionModal,
} from './instaExtras.js';
import { checkAppUpdate } from './updateChecker.js';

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
  let replyTo = null; // { id, username }
  const listWrap = h('div', {}, h('p', { className: 'user-row-sub' }, 'Loading comments...'));
  const replyBanner = h('div', { style: { display: 'none', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', color: 'var(--text-secondary)', marginBottom: '6px' } });
  const input = h('input', {
    type: 'text',
    className: 'input',
    placeholder: post.comments_disabled ? 'Comments are turned off' : 'Add a comment...',
    disabled: Boolean(post.comments_disabled),
    maxLength: 500,
  });
  const submitBtn = h(
    'button',
    { type: 'submit', className: 'btn btn-primary btn-sm', disabled: Boolean(post.comments_disabled) },
    'Post'
  );

  function syncReplyBanner() {
    if (!replyTo) {
      replyBanner.style.display = 'none';
      replyBanner.innerHTML = '';
      return;
    }
    replyBanner.style.display = 'flex';
    replyBanner.innerHTML = '';
    replyBanner.append(
      h('span', {}, `Replying to @${replyTo.username}`),
      h(
        'button',
        {
          type: 'button',
          className: 'icon-btn',
          onClick: () => {
            replyTo = null;
            syncReplyBanner();
          },
        },
        icons.close(14)
      )
    );
  }

  const emojiRow = !post.comments_disabled
    ? h(
        'div',
        { style: { display: 'flex', justifyContent: 'space-between', marginBottom: '8px' } },
        ...['❤️', '🙌', '🔥', '👏', '😍', '🤩', '🎉'].map((em) =>
          h(
            'button',
            {
              type: 'button',
              style: { fontSize: '19px', padding: '2px 6px' },
              onClick: () => {
                input.value = `${input.value}${em}`;
                input.focus();
              },
            },
            em
          )
        )
      )
    : null;

  const form = h(
    'div',
    { style: { width: '100%' } },
    emojiRow,
    replyBanner,
    h(
      'form',
      {
        style: { display: 'flex', gap: '8px' },
        onSubmit: async (e) => {
          e.preventDefault();
          if (post.comments_disabled) return;
          const text = input.value.trim();
          if (!text) return;
          submitBtn.disabled = true;
          try {
            const payload = replyTo ? { text, parent_id: replyTo.id } : { text };
            const data = await api.post(`/api/posts/${post.id}/comments`, payload);
            input.value = '';
            replyTo = null;
            syncReplyBanner();
            post.comments_count = data.comments_count;
            if (onCountChange) onCountChange(data.comments_count);
            await loadComments();
          } catch (err) {
            showToast(err.message, true);
          } finally {
            submitBtn.disabled = Boolean(post.comments_disabled);
          }
        },
      },
      input,
      submitBtn
    )
  );

  createModalShell('Comments', listWrap, form);

  function renderCommentRow(c, isReply = false) {
    const canDelete = store.user && (c.user_id === store.user.id || post.user_id === store.user.id);
    const isOwner = store.user && post.user_id === store.user.id;
    return h(
      'div',
      { className: 'user-row', style: { alignItems: 'flex-start', paddingLeft: isReply ? '38px' : '0' } },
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
          renderAvatar(c.avatar_url, isReply ? 26 : 32)
        ),
        h(
          'div',
          { style: { minWidth: 0, flex: 1 } },
          c.is_pinned ? h('div', { style: { fontSize: '10.5px', fontWeight: 700, color: 'var(--accent)', marginBottom: '2px' } }, '📌 Pinned') : null,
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
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '12px', marginTop: '4px' } },
            h('span', { className: 'post-time', style: { marginTop: 0 } }, formatRelativeTime(c.created_at)),
            c.likes_count > 0 ? h('span', { className: 'post-time', style: { marginTop: 0 } }, `${c.likes_count} ${c.likes_count === 1 ? 'like' : 'likes'}`) : null,
            !post.comments_disabled && !isReply
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'post-time',
                    style: { marginTop: 0, fontWeight: 700 },
                    onClick: () => {
                      replyTo = { id: c.id, username: c.username };
                      syncReplyBanner();
                      input.focus();
                    },
                  },
                  'Reply'
                )
              : null,
            isOwner && !isReply
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'post-time',
                    style: { marginTop: 0, fontWeight: 700 },
                    onClick: async () => {
                      if (c.is_pinned) await api.del(`/api/comments/${c.id}/pin`);
                      else await api.post(`/api/comments/${c.id}/pin`);
                      await loadComments();
                    },
                  },
                  c.is_pinned ? 'Unpin' : 'Pin'
                )
              : null
          )
        )
      ),
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: '4px' } },
        h(
          'button',
          {
            type: 'button',
            className: 'icon-btn',
            style: { color: c.is_liked ? 'var(--heart)' : 'var(--text-secondary)' },
            title: 'Like comment',
            onClick: async () => {
              try {
                if (c.is_liked) await api.del(`/api/comments/${c.id}/like`);
                else await api.post(`/api/comments/${c.id}/like`);
                await loadComments();
              } catch (err) {
                showToast(err.message, true);
              }
            },
          },
          icons.heart(Boolean(c.is_liked), 15)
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
              icons.trash(15)
            )
          : null
      )
    );
  }

  async function loadComments() {
    try {
      const data = await api.get(`/api/posts/${post.id}/comments`);
      listWrap.innerHTML = '';
      if (!data.comments.length) {
        listWrap.appendChild(
          h('div', { className: 'empty-state' }, post.comments_disabled ? 'Comments are turned off.' : 'No comments yet. Be the first to reply!')
        );
        return;
      }

      const parents = data.comments.filter((c) => !c.parent_id);
      const repliesMap = new Map();
      for (const c of data.comments) {
        if (c.parent_id) {
          const arr = repliesMap.get(c.parent_id) || [];
          arr.push(c);
          repliesMap.set(c.parent_id, arr);
        }
      }

      for (const p of parents) {
        listWrap.appendChild(renderCommentRow(p, false));
        for (const r of repliesMap.get(p.id) || []) {
          listWrap.appendChild(renderCommentRow(r, true));
        }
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
  const shareStoryBtn =
    post.media_type === 'image'
      ? h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-full',
            style: { marginBottom: '10px', justifyContent: 'center' },
            onClick: async () => {
              shareStoryBtn.disabled = true;
              shareStoryBtn.textContent = 'Posting to Story...';
              try {
                const imgRes = await fetch(resolveUrl(post.media_url));
                const rawBlob = await imgRes.blob();
                const bmp = await createImageBitmap(rawBlob);
                const canvas = document.createElement('canvas');
                canvas.width = 720;
                canvas.height = 1280;
                const c = canvas.getContext('2d');
                const grad = c.createLinearGradient(0, 0, 720, 1280);
                grad.addColorStop(0, '#1f1135');
                grad.addColorStop(1, '#0d1b2a');
                c.fillStyle = grad;
                c.fillRect(0, 0, 720, 1280);
                const scale = Math.min(600 / bmp.width, 820 / bmp.height);
                const dw = bmp.width * scale;
                const dh = bmp.height * scale;
                const dx = (720 - dw) / 2;
                const dy = (1280 - dh) / 2 - 20;
                c.save();
                c.beginPath();
                c.roundRect(dx, dy, dw, dh, 24);
                c.clip();
                c.drawImage(bmp, dx, dy, dw, dh);
                c.restore();
                c.fillStyle = 'rgba(0,0,0,0.68)';
                c.beginPath();
                c.roundRect(dx + 16, dy + 16, 260, 40, 20);
                c.fill();
                c.fillStyle = '#fff';
                c.font = 'bold 20px system-ui, sans-serif';
                c.fillText(`@${post.author?.username || 'pixgram'}`, dx + 32, dy + 43);

                const storyBlob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.9));
                const fd = new FormData();
                fd.append('media', new File([storyBlob], 'share_story.jpg', { type: 'image/jpeg' }));
                fd.append('caption_text', `Shared post by @${post.author?.username || 'pixgram'}`);
                await api.upload('/api/stories', 'POST', fd);
                closeModal();
                showToast('Added post to your Story!');
              } catch (err) {
                showToast(err.message || 'Could not share to story', true);
                shareStoryBtn.disabled = false;
                shareStoryBtn.textContent = 'Add Post to Your Story';
              }
            },
          },
          icons.plusSquare(16),
          'Add Post to Your Story'
        )
      : null;

  const searchInput = h('input', {
    type: 'search',
    className: 'input',
    placeholder: 'Search people to send to...',
    style: { marginBottom: '10px' },
  });
  const usersList = h('div', {}, h('p', { className: 'user-row-sub' }, 'Loading users...'));

  const body = h('div', {}, shareStoryBtn, noteInput, searchInput, usersList);
  createModalShell('Share Post', body);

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
  const phoneInput = h('input', {
    className: 'input',
    type: 'tel',
    value: profile.phone || '',
    placeholder: 'e.g. 9876543210 or +919876543210',
    maxLength: 20,
  });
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
          fd.append('phone', phoneInput.value.trim());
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
    h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Mobile Number (for OTP)'), phoneInput),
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
          onClick: async () => {
            const res = await api.put(`/api/posts/${post.id}`, { is_pinned: !post.is_pinned });
            post.is_pinned = res.post.is_pinned;
            closeModal();
            showToast(post.is_pinned ? 'Pinned to your profile' : 'Unpinned from profile');
            if (onEdited) onEdited(res.post);
          },
        },
        icons.pin(16),
        post.is_pinned ? 'Unpin from Profile' : 'Pin to Your Profile'
      )
    );
    list.appendChild(
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-secondary btn-full',
          onClick: async () => {
            await api.put(`/api/posts/${post.id}`, { is_archived: !post.is_archived });
            closeModal();
            showToast(post.is_archived ? 'Restored to profile' : 'Moved to Archive');
            if (onDeleted) onDeleted(post.id);
          },
        },
        icons.archive(16),
        post.is_archived ? 'Show on Profile' : 'Archive Post'
      )
    );
    list.appendChild(
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-secondary btn-full',
          onClick: async () => {
            const res = await api.put(`/api/posts/${post.id}`, { comments_disabled: !post.comments_disabled });
            post.comments_disabled = res.post.comments_disabled;
            closeModal();
            showToast(post.comments_disabled ? 'Commenting turned off' : 'Commenting turned on');
            if (onEdited) onEdited(res.post);
          },
        },
        icons.comment(16),
        post.comments_disabled ? 'Turn On Commenting' : 'Turn Off Commenting'
      )
    );
    list.appendChild(
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-secondary btn-full',
          onClick: async () => {
            const res = await api.put(`/api/posts/${post.id}`, { hide_likes: !post.hide_likes });
            post.hide_likes = res.post.hide_likes;
            closeModal();
            showToast(post.hide_likes ? 'Like count hidden' : 'Like count visible');
            if (onEdited) onEdited(res.post);
          },
        },
        icons.heart(false, 16),
        post.hide_likes ? 'Unhide Like Count' : 'Hide Like Count'
      )
    );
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
  } else if (store.user && post.author?.username) {
    list.appendChild(
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-danger btn-full',
          onClick: async () => {
            await api.post(`/api/users/${encodeURIComponent(post.author.username)}/block`);
            closeModal();
            showToast(`Blocked @${post.author.username}`);
            if (onDeleted) onDeleted(post.id);
          },
        },
        icons.block(16),
        `Block @${post.author.username}`
      )
    );
  }

  list.appendChild(
    h(
      'button',
      {
        type: 'button',
        className: 'btn btn-secondary btn-full',
        onClick: () => openSaveToCollectionModal(post),
      },
      icons.bookmark(false, 16),
      'Save to Collection'
    )
  );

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

export function openPasswordRecoveryModal() {
  const me = store.user;
  if (!me) return;

  const statusNote = h('p', { className: 'user-row-sub', style: { whiteSpace: 'normal', marginBottom: '12px' } }, 'Loading recovery status...');
  const questionInput = h('input', {
    className: 'input',
    type: 'text',
    placeholder: 'e.g. Favourite school friend or city?',
    maxLength: 120,
    required: true,
  });
  const answerInput = h('input', {
    className: 'input',
    type: 'text',
    placeholder: 'Your secret answer (remember this!)',
    maxLength: 80,
    required: true,
  });
  const saveRecoveryBtn = h('button', { type: 'submit', className: 'btn btn-primary btn-full' }, 'Save Security Question');

  const keyBox = h('div', {
    style: {
      display: 'none',
      padding: '10px 12px',
      borderRadius: '10px',
      border: '1px dashed var(--accent-primary)',
      background: 'var(--bg-elevated)',
      textAlign: 'center',
      fontFamily: 'monospace',
      fontSize: '18px',
      fontWeight: '700',
      letterSpacing: '1.5px',
      marginTop: '8px',
    },
  });

  const regenKeyBtn = h(
    'button',
    {
      type: 'button',
      className: 'btn btn-secondary btn-full',
      onClick: async () => {
        regenKeyBtn.disabled = true;
        try {
          const res = await api.post('/api/auth/recovery', { regenerateBackupKey: true });
          const k = res.backup_recovery_key || '';
          keyBox.textContent = `New Backup Key: ${k}`;
          keyBox.style.display = 'block';
          try {
            await navigator.clipboard.writeText(k);
            showToast('New Backup Key generated & copied!');
          } catch {
            showToast('New Backup Key generated — save it safely!');
          }
        } catch (err) {
          showToast(err.message, true);
        } finally {
          regenKeyBtn.disabled = false;
        }
      },
    },
    'Generate New Backup Recovery Key'
  );

  const curPassInput = h('input', {
    className: 'input',
    type: 'password',
    placeholder: 'Current password',
    required: true,
    autoComplete: 'current-password',
  });
  const newPassInput = h('input', {
    className: 'input',
    type: 'password',
    placeholder: 'New password (min 6 chars)',
    required: true,
    minLength: 6,
    autoComplete: 'new-password',
  });
  const changePassBtn = h('button', { type: 'submit', className: 'btn btn-secondary btn-full' }, 'Update Password');

  const body = h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: '16px' } },
    statusNote,
    h(
      'form',
      {
        onSubmit: async (e) => {
          e.preventDefault();
          saveRecoveryBtn.disabled = true;
          try {
            await api.post('/api/auth/recovery', {
              question: questionInput.value.trim(),
              answer: answerInput.value.trim(),
            });
            answerInput.value = '';
            showToast('Security question saved!');
            statusNote.textContent = 'Security Question & Backup Recovery active — aap Forgot Password se bina email ke bhi recover kar sakte ho.';
          } catch (err) {
            showToast(err.message, true);
          } finally {
            saveRecoveryBtn.disabled = false;
          }
        },
      },
      h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Security Question'), questionInput),
      h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Secret Answer'), answerInput),
      saveRecoveryBtn
    ),
    h('div', { style: { borderTop: '1px solid var(--border-subtle)', paddingTop: '12px' } }, regenKeyBtn, keyBox),
    h(
      'form',
      {
        style: { borderTop: '1px solid var(--border-subtle)', paddingTop: '12px' },
        onSubmit: async (e) => {
          e.preventDefault();
          changePassBtn.disabled = true;
          try {
            await api.post('/api/auth/change-password', {
              currentPassword: curPassInput.value,
              newPassword: newPassInput.value,
            });
            curPassInput.value = '';
            newPassInput.value = '';
            showToast('Password updated!');
          } catch (err) {
            showToast(err.message, true);
          } finally {
            changePassBtn.disabled = false;
          }
        },
      },
      h('div', { style: { fontWeight: '600', marginBottom: '8px', fontSize: '14px' } }, 'Change Password'),
      h('div', { className: 'field-group' }, curPassInput),
      h('div', { className: 'field-group' }, newPassInput),
      changePassBtn
    )
  );

  api
    .get('/api/auth/recovery')
    .then((r) => {
      if (r.question) questionInput.value = r.question;
      statusNote.textContent = r.hasQuestion
        ? 'Security Question & Backup Key ready! Password bhoolne par turant reset ho sakta hai.'
        : 'Security Question set kar lo taaki kabhi password bhoolne par aap khud 10 second me account wapas pa sako.';
    })
    .catch(() => {
      statusNote.textContent = 'Configure security question or change password below.';
    });

  createModalShell('Password & Account Recovery', body);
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
          openInsightsModal();
        },
      },
      h('span', { className: 'menu-item-left' }, icons.chart(20), 'Insights & Views'),
      icons.chevronRight(16)
    ),
    h(
      'button',
      {
        type: 'button',
        className: 'menu-item-btn',
        onClick: () => {
          closeModal();
          openArchiveModal({ onRestore: onPrivacyChanged });
        },
      },
      h('span', { className: 'menu-item-left' }, icons.archive(20), 'Archive (Posts & Stories)'),
      icons.chevronRight(16)
    ),
    h(
      'button',
      {
        type: 'button',
        className: 'menu-item-btn',
        onClick: () => {
          closeModal();
          openCloseFriendsModal();
        },
      },
      h('span', { className: 'menu-item-left' }, icons.star(false, 20), 'Close Friends ★'),
      icons.chevronRight(16)
    ),
    h(
      'button',
      {
        type: 'button',
        className: 'menu-item-btn',
        onClick: () => {
          closeModal();
          openQrProfileModal(me);
        },
      },
      h('span', { className: 'menu-item-left' }, icons.qr(20), 'My QR Code'),
      icons.chevronRight(16)
    ),
    h(
      'button',
      {
        type: 'button',
        className: 'menu-item-btn',
        onClick: () => {
          closeModal();
          openBlockedUsersModal();
        },
      },
      h('span', { className: 'menu-item-left' }, icons.block(20), 'Blocked Accounts'),
      icons.chevronRight(16)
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
      h('span', { className: 'menu-item-left' }, icons.videoCall(20), 'Messages, Groups, Vanish & Calls'),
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
      'button',
      {
        type: 'button',
        className: 'menu-item-btn',
        onClick: () => {
          closeModal();
          openPasswordRecoveryModal();
        },
      },
      h('span', { className: 'menu-item-left' }, icons.lock(20), 'Password & Account Recovery'),
      icons.chevronRight(16)
    ),
    h(
      'div',
      { className: 'menu-item-btn', style: { cursor: 'default' } },
      h('span', { className: 'menu-item-left' }, icons.sparkles(20), 'Appearance'),
      themePills
    ),
    h(
      'button',
      {
        type: 'button',
        className: 'menu-item-btn',
        onClick: () => {
          closeModal();
          checkAppUpdate({ force: true });
        },
      },
      h('span', { className: 'menu-item-left' }, icons.download(20), 'Check for Update (v5.0.02)'),
      icons.chevronRight(16)
    ),
    !window.PixGramNative
      ? h(
          'a',
          {
            href: resolveUrl('/PixGram-v5.0.02.apk'),
            download: 'PixGram-v5.0.02.apk',
            className: 'menu-item-btn',
          },
          h('span', { className: 'menu-item-left' }, icons.download(20), 'Download Android APK (v5.0.02)'),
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
