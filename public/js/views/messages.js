import { api } from '../api.js';
import { closeModal, createModalShell } from '../components/modals.js';
import { openPostDetailModal } from '../components/postDetailModal.js';
import { startCall } from '../components/videoCall.js';
import { resolveUrl } from '../config.js';
import { icons } from '../icons.js';
import { navigate, openProfile, refreshSession, store } from '../state.js';
import {
  formatRelativeTime,
  h,
  renderAvatar,
  renderVerifiedBadge,
  showToast,
} from '../utils.js';

export function renderMessagesView() {
  let activePeer = store.dmActivePeer || null;
  let activeGroupId = null;
  store.dmActivePeer = null;

  let pollTimer = null;
  let vanishMode = false;
  let replyToMsg = null;
  let chatTheme = 'default';
  let recorder = null;
  let recordedChunks = [];

  const CHAT_THEMES = ['default', 'love', 'midnight', 'ocean', 'sunset'];

  const shell = h('div', { className: `dm-shell${activePeer ? ' thread-open' : ''}` });
  const threadsPane = h('div', { className: 'dm-threads-pane' });
  const chatPane = h('div', { className: 'dm-chat-pane' });

  const searchInput = h('input', {
    type: 'search',
    className: 'input',
    placeholder: 'Search people or Ask PixAI...',
    style: { padding: '8px 12px', fontSize: '13px' },
  });
  const notesStrip = h('div', { className: 'notes-strip' });
  const threadList = h('div', { className: 'dm-thread-list' });

  function openNewGroupModal() {
    const nameInput = h('input', {
      type: 'text',
      className: 'input',
      placeholder: 'Group name (e.g. Squad, Family)...',
      maxLength: 50,
      required: true,
    });
    const usersInput = h('input', {
      type: 'text',
      className: 'input',
      placeholder: 'Add usernames (comma separated, e.g. rahul, priya)',
      maxLength: 200,
    });
    const createBtn = h('button', { type: 'submit', className: 'btn btn-primary btn-full' }, 'Create Group Chat');
    const form = h(
      'form',
      {
        onSubmit: async (e) => {
          e.preventDefault();
          const name = nameInput.value.trim();
          if (!name) return;
          createBtn.disabled = true;
          try {
            const usernames = usersInput.value
              .split(/[,\s]+/)
              .map((s) => s.replace(/^@/, '').trim())
              .filter(Boolean);
            const res = await api.post('/api/messages/groups', { name, usernames });
            closeModal();
            showToast(`Group "${res.group.name}" created!`);
            await loadThreads(searchInput.value.trim());
            openGroupChat(res.group.id);
          } catch (err) {
            showToast(err.message, true);
            createBtn.disabled = false;
          }
        },
      },
      h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Group Name'), nameInput),
      h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Members'), usersInput),
      createBtn
    );
    createModalShell('New Group Chat', form);
  }

  threadsPane.append(
    h(
      'div',
      { className: 'dm-pane-header' },
      h('span', {}, store.user?.username || 'Messages'),
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: '4px' } },
        h(
          'button',
          {
            type: 'button',
            className: 'icon-btn',
            title: 'Create Group Chat',
            onClick: openNewGroupModal,
          },
          icons.group(21)
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'icon-btn',
            title: 'Ask PixAI',
            onClick: () => navigate('/ai'),
          },
          icons.aiRing(22)
        )
      )
    ),
    h('div', { style: { padding: '8px 12px', borderBottom: '1px solid var(--border-subtle)' } }, searchInput),
    notesStrip,
    threadList
  );

  shell.append(threadsPane, chatPane);

  function openNoteEditor(existingText = '') {
    const noteInput = h('input', {
      type: 'text',
      className: 'input',
      value: existingText,
      placeholder: 'Share a thought (60 chars)...',
      maxLength: 60,
      required: true,
    });
    const saveBtn = h('button', { type: 'submit', className: 'btn btn-primary btn-full' }, 'Share Note');
    const delBtn = existingText
      ? h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-full',
            style: { marginTop: '8px' },
            onClick: async () => {
              try {
                await api.del('/api/messages/notes');
                closeModal();
                showToast('Note cleared');
                loadNotes();
              } catch (err) {
                showToast(err.message, true);
              }
            },
          },
          'Delete Note'
        )
      : null;

    const form = h(
      'form',
      {
        onSubmit: async (e) => {
          e.preventDefault();
          const text = noteInput.value.trim();
          if (!text) return;
          saveBtn.disabled = true;
          try {
            await api.post('/api/messages/notes', { text });
            closeModal();
            showToast('Note shared for 24h');
            loadNotes();
          } catch (err) {
            showToast(err.message, true);
            saveBtn.disabled = false;
          }
        },
      },
      h('div', { className: 'field-group' }, noteInput),
      saveBtn,
      delBtn
    );

    createModalShell('Your 24h Note', form);
  }

  async function loadNotes() {
    try {
      const data = await api.get('/api/messages/notes');
      const notes = data.notes || [];
      notesStrip.innerHTML = '';

      const myNote = notes.find((n) => n.is_self);
      if (store.user) {
        notesStrip.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: 'note-item',
              onClick: () => openNoteEditor(myNote?.text || ''),
            },
            h(
              'span',
              { className: `note-bubble${myNote ? '' : ' placeholder'}` },
              myNote ? myNote.text : 'Note...'
            ),
            renderAvatar(store.user.avatar_url, 54),
            h('span', { className: 'story-label muted' }, 'Your note')
          )
        );
      }

      for (const n of notes) {
        if (n.is_self) continue;
        notesStrip.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: 'note-item',
              onClick: () => openThread(n.username),
            },
            h('span', { className: 'note-bubble' }, n.text),
            renderAvatar(n.avatar_url, 54),
            h('span', { className: 'story-label' }, n.username)
          )
        );
      }
    } catch {
      // non-fatal
    }
  }

  async function loadThreads(searchQuery = '') {
    try {
      const [threadsRes, groupsRes, searchRes] = await Promise.all([
        api.get('/api/messages/threads'),
        api.get('/api/messages/groups'),
        searchQuery
          ? api.get(`/api/users/search?q=${encodeURIComponent(searchQuery)}&limit=10`)
          : Promise.resolve({ users: [] }),
      ]);

      threadList.innerHTML = '';

      // Pinned PixAI Assistant row
      if (!searchQuery) {
        threadList.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: 'dm-thread-item',
              onClick: () => navigate('/ai'),
            },
            icons.aiRing(42),
            h(
              'div',
              { style: { minWidth: 0, flex: 1 } },
              h('div', { style: { fontWeight: 700 } }, 'PixAI'),
              h('div', { className: 'user-row-sub' }, 'Ask AI anything • Captions, Reels & Ideas')
            )
          )
        );
      }

      if (searchQuery) {
        const matches = (searchRes.users || []).filter((u) => !store.user || u.id !== store.user.id);
        if (!matches.length) {
          threadList.appendChild(h('div', { className: 'empty-state' }, 'No matching accounts.'));
          return;
        }
        for (const u of matches) {
          threadList.appendChild(
            h(
              'button',
              {
                type: 'button',
                className: `dm-thread-item${activePeer === u.username ? ' active' : ''}`,
                onClick: () => openThread(u.username),
              },
              renderAvatar(u.avatar_url, 42),
              h(
                'div',
                { style: { minWidth: 0, flex: 1 } },
                h('div', { style: { fontWeight: 700 } }, u.username, u.is_verified ? renderVerifiedBadge() : null),
                h('div', { className: 'user-row-sub' }, u.full_name || 'Start conversation')
              )
            )
          );
        }
        return;
      }

      if (!threadsRes.threads.length && !(groupsRes.groups || []).length) {
        threadList.appendChild(
          h(
            'div',
            { className: 'empty-state' },
            icons.send(34),
            h('h3', {}, 'No messages yet'),
            h('p', {}, 'Search someone above to chat, create a Group, or Video Call!')
          )
        );
        return;
      }

      for (const grp of groupsRes.groups || []) {
        threadList.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: `dm-thread-item${activeGroupId === grp.id ? ' active' : ''}`,
              onClick: () => openGroupChat(grp.id),
            },
            h('span', { className: 'music-cover-fallback', style: { width: '42px', height: '42px', borderRadius: '50%' } }, icons.group(20)),
            h(
              'div',
              { style: { minWidth: 0, flex: 1 } },
              h('div', { style: { fontWeight: 700 } }, grp.name),
              h('div', { className: 'user-row-sub' }, grp.last_text || `${grp.members_count || 1} members`)
            )
          )
        );
      }

      for (const t of threadsRes.threads) {
        const preview = t.last_message.text
          ? t.last_message.text
          : t.last_message.post_id
          ? 'Shared a post'
          : t.last_message.media_type
          ? `Sent a ${t.last_message.media_type}`
          : '';
        threadList.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: `dm-thread-item${activePeer === t.peer.username ? ' active' : ''}`,
              onClick: () => openThread(t.peer.username),
            },
            renderAvatar(t.peer.avatar_url, 44, { online: Boolean(t.peer.is_online) }),
            h(
              'div',
              { style: { minWidth: 0, flex: 1 } },
              h(
                'div',
                { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
                h(
                  'span',
                  { style: { fontWeight: 700 } },
                  t.peer.username,
                  t.peer.is_verified ? renderVerifiedBadge() : null
                ),
                h('span', { className: 'post-time', style: { marginTop: 0 } }, formatRelativeTime(t.last_message.created_at))
              ),
              h(
                'div',
                {
                  className: 'user-row-sub',
                  style: {
                    fontWeight: t.unread_count > 0 ? 700 : 400,
                    color: t.unread_count > 0 ? 'var(--text)' : undefined,
                  },
                },
                preview
              )
            ),
            t.unread_count > 0
              ? h('span', { className: 'badge-dot', style: { position: 'static' } }, String(t.unread_count))
              : null
          )
        );
      }
    } catch (err) {
      showToast(err.message, true);
    }
  }

  function renderEmptyChatPane() {
    chatPane.innerHTML = '';
    chatPane.appendChild(
      h(
        'div',
        { className: 'empty-state', style: { margin: 'auto' } },
        icons.send(42),
        h('h3', {}, 'Your Messages'),
        h('p', {}, 'Select a chat to message, send voice notes, use Vanish Mode, or Video Call.')
      )
    );
  }

  async function openGroupChat(groupId) {
    activePeer = null;
    activeGroupId = groupId;
    if (pollTimer) clearInterval(pollTimer);
    shell.classList.add('thread-open');
    loadThreads(searchInput.value.trim());

    chatPane.innerHTML = '';
    const headerSlot = h('div', { className: 'dm-pane-header' }, 'Loading group...');
    const messagesScroll = h('div', { className: 'dm-messages-scroll' });
    const msgInput = h('input', { type: 'text', placeholder: 'Message group...', maxLength: 1000 });
    const composer = h(
      'form',
      {
        className: 'dm-composer',
        onSubmit: async (e) => {
          e.preventDefault();
          const text = msgInput.value.trim();
          if (!text) return;
          msgInput.value = '';
          await api.post(`/api/messages/groups/${groupId}`, { text });
          await fetchGroup(true);
          loadThreads(searchInput.value.trim());
        },
      },
      msgInput,
      h('button', { type: 'submit', className: 'btn btn-primary btn-sm' }, 'Send')
    );
    chatPane.append(headerSlot, messagesScroll, composer);

    let lastSig = '';
    async function fetchGroup(force = false) {
      if (activeGroupId !== groupId) return;
      try {
        const res = await api.get(`/api/messages/groups/${groupId}`);
        headerSlot.innerHTML = '';
        headerSlot.append(
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
            h(
              'button',
              {
                type: 'button',
                className: 'icon-btn',
                onClick: () => {
                  activeGroupId = null;
                  if (pollTimer) clearInterval(pollTimer);
                  shell.classList.remove('thread-open');
                  renderEmptyChatPane();
                },
              },
              icons.back(20)
            ),
            h('strong', {}, res.group.name),
            h('span', { className: 'user-row-sub' }, `(${res.members.length} members)`)
          )
        );
        const sig = res.messages.map((m) => m.id).join(',');
        if (force || sig !== lastSig) {
          lastSig = sig;
          messagesScroll.innerHTML = '';
          if (!res.messages.length) {
            messagesScroll.appendChild(h('div', { className: 'empty-state' }, 'Say hi to your group!'));
          } else {
            for (const m of res.messages) {
              const isMine = store.user && m.sender_id === store.user.id;
              messagesScroll.appendChild(
                h(
                  'div',
                  { className: `dm-bubble-wrap ${isMine ? 'mine' : 'theirs'}` },
                  !isMine ? h('span', { className: 'post-time', style: { marginBottom: '2px' } }, `@${m.sender_username}`) : null,
                  h('div', { className: 'dm-bubble' }, m.text),
                  h('span', { className: 'post-time' }, formatRelativeTime(m.created_at))
                )
              );
            }
          }
          if (force) messagesScroll.scrollTop = messagesScroll.scrollHeight;
        }
      } catch (err) {
        showToast(err.message, true);
      }
    }
    await fetchGroup(true);
    pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible') fetchGroup(false);
    }, 3000);
  }

  async function openThread(username) {
    activeGroupId = null;
    activePeer = username;
    vanishMode = false;
    replyToMsg = null;
    shell.classList.add('thread-open');
    loadThreads(searchInput.value.trim());

    chatPane.innerHTML = '';
    const headerSlot = h('div', { className: 'dm-pane-header' }, 'Loading...');
    const vanishSlot = h('div');
    const messagesScroll = h('div', { className: 'dm-messages-scroll' });
    const typingSlot = h('div');
    const replySlot = h('div');
    const msgInput = h('input', {
      type: 'text',
      placeholder: 'Message...',
      maxLength: 1000,
    });
    const sendBtn = h('button', { type: 'submit', className: 'btn btn-primary btn-sm' }, 'Send');

    function renderReplyBar() {
      replySlot.innerHTML = '';
      if (!replyToMsg) return;
      replySlot.appendChild(
        h(
          'div',
          { className: 'vanish-banner', style: { background: 'var(--surface-elevated)' } },
          h('span', {}, `Replying to: "${(replyToMsg.text || replyToMsg.media_type || 'message').slice(0, 48)}"`),
          h(
            'button',
            {
              type: 'button',
              className: 'icon-btn',
              onClick: () => {
                replyToMsg = null;
                renderReplyBar();
              },
            },
            icons.close(14)
          )
        )
      );
    }

    let lastTypingSent = 0;
    msgInput.addEventListener('input', () => {
      const now = Date.now();
      if (now - lastTypingSent > 2500) {
        lastTypingSent = now;
        api.post(`/api/messages/with/${encodeURIComponent(username)}/typing`, {}).catch(() => {});
      }
    });

    const mediaPicker = h('input', {
      type: 'file',
      accept: 'image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime',
      style: { display: 'none' },
      onChange: async () => {
        const f = mediaPicker.files?.[0];
        if (!f) return;
        try {
          const fd = new FormData();
          fd.append('media', f);
          fd.append('text', msgInput.value.trim());
          fd.append('is_vanish', vanishMode ? 'true' : 'false');
          await api.upload(`/api/messages/with/${encodeURIComponent(username)}`, 'POST', fd);
          msgInput.value = '';
          mediaPicker.value = '';
          await fetchMessages(true);
          loadThreads(searchInput.value.trim());
        } catch (err) {
          showToast(err.message, true);
        }
      },
    });

    const voiceBtn = h(
      'button',
      {
        type: 'button',
        className: 'icon-btn',
        title: 'Record Voice Note',
        onClick: async () => {
          if (recorder && recorder.state === 'recording') {
            recorder.stop();
            return;
          }
          if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
            showToast('Voice recording requires HTTPS or localhost.', true);
            return;
          }
          try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            recordedChunks = [];
            recorder = new MediaRecorder(stream);
            recorder.ondataavailable = (ev) => {
              if (ev.data.size > 0) recordedChunks.push(ev.data);
            };
            recorder.onstop = async () => {
              stream.getTracks().forEach((t) => t.stop());
              voiceBtn.style.color = '';
              const mime = recorder.mimeType || 'audio/webm';
              const blob = new Blob(recordedChunks, { type: mime });
              const ext = mime.includes('ogg') ? '.ogg' : mime.includes('mp4') ? '.m4a' : '.webm';
              const file = new File([blob], `voice${ext}`, { type: mime.split(';')[0] });
              const fd = new FormData();
              fd.append('media', file);
              fd.append('is_vanish', vanishMode ? 'true' : 'false');
              try {
                await api.upload(`/api/messages/with/${encodeURIComponent(username)}`, 'POST', fd);
                await fetchMessages(true);
                loadThreads(searchInput.value.trim());
              } catch (err) {
                showToast(err.message, true);
              }
            };
            recorder.start();
            voiceBtn.style.color = 'var(--heart)';
            showToast('Recording voice note... tap mic again to send');
          } catch (err) {
            showToast(err.message || 'Microphone denied', true);
          }
        },
      },
      icons.mic(20)
    );

    const composer = h(
      'form',
      {
        className: 'dm-composer',
        onSubmit: async (e) => {
          e.preventDefault();
          const text = msgInput.value.trim();
          if (!text) return;
          sendBtn.disabled = true;
          try {
            await api.post(`/api/messages/with/${encodeURIComponent(username)}`, {
              text,
              is_vanish: vanishMode,
              reply_to_id: replyToMsg?.id || null,
            });
            msgInput.value = '';
            replyToMsg = null;
            renderReplyBar();
            await fetchMessages(true);
            loadThreads(searchInput.value.trim());
          } catch (err) {
            showToast(err.message, true);
          } finally {
            sendBtn.disabled = false;
            msgInput.focus();
          }
        },
      },
      mediaPicker,
      h(
        'button',
        {
          type: 'button',
          className: 'icon-btn',
          title: 'Send photo or video',
          onClick: () => mediaPicker.click(),
        },
        icons.image(20)
      ),
      voiceBtn,
      msgInput,
      sendBtn
    );

    function renderVanishBar() {
      vanishSlot.innerHTML = '';
      msgInput.placeholder = vanishMode ? 'Private Vanish message...' : 'Message...';
      if (!vanishMode) return;
      vanishSlot.appendChild(
        h(
          'div',
          { className: 'vanish-banner' },
          h('span', {}, '🛡️ Private Vanish Mode — Clear messages anytime'),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm btn-secondary',
              onClick: async () => {
                try {
                  await api.del(`/api/messages/with/${encodeURIComponent(username)}/vanish`);
                  await fetchMessages(false);
                  showToast('Private vanish messages cleared');
                } catch (err) {
                  showToast(err.message, true);
                }
              },
            },
            'Clear Now'
          )
        )
      );
    }

    chatPane.append(headerSlot, vanishSlot, messagesScroll, typingSlot, replySlot, composer);

    let lastSignature = '';

    async function fetchMessages(forceScroll = false) {
      if (activePeer !== username) return;
      try {
        const data = await api.get(`/api/messages/with/${encodeURIComponent(username)}`);
        chatTheme = data.chat_theme || 'default';
        messagesScroll.className = `dm-messages-scroll${chatTheme !== 'default' ? ` dm-theme-${chatTheme}` : ''}`;

        headerSlot.innerHTML = '';
        headerSlot.append(
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 } },
            h(
              'button',
              {
                type: 'button',
                className: 'icon-btn',
                onClick: () => {
                  activePeer = null;
                  shell.classList.remove('thread-open');
                  if (pollTimer) {
                    clearInterval(pollTimer);
                    pollTimer = null;
                  }
                  renderEmptyChatPane();
                },
              },
              icons.back(20)
            ),
            h(
              'button',
              {
                type: 'button',
                style: { display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700, minWidth: 0, textAlign: 'left' },
                onClick: () => openProfile(data.peer.username),
              },
              renderAvatar(data.peer.avatar_url, 34, { online: Boolean(data.peer.is_online) }),
              h(
                'div',
                { style: { minWidth: 0 } },
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: '4px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                  data.peer.username,
                  data.peer.is_verified ? renderVerifiedBadge() : null
                ),
                h(
                  'div',
                  { className: 'user-row-sub', style: { fontSize: '11px', fontWeight: 400 } },
                  data.peer.is_online
                    ? 'Active now'
                    : data.peer.last_active_at
                    ? `Active ${formatRelativeTime(data.peer.last_active_at)}`
                    : 'Direct message'
                )
              )
            )
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '2px' } },
            h(
              'button',
              {
                type: 'button',
                className: 'icon-btn',
                title: 'Voice Call',
                onClick: () => startCall(data.peer, 'audio'),
              },
              icons.phone(19)
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'icon-btn',
                title: 'Video Call',
                onClick: () => startCall(data.peer, 'video'),
              },
              icons.videoCall(21)
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'icon-btn',
                title: 'Change Chat Theme',
                onClick: async () => {
                  const next = CHAT_THEMES[(CHAT_THEMES.indexOf(chatTheme) + 1) % CHAT_THEMES.length];
                  const res = await api.post(`/api/messages/with/${encodeURIComponent(username)}/theme`, { theme: next });
                  chatTheme = res.theme;
                  messagesScroll.className = `dm-messages-scroll${chatTheme !== 'default' ? ` dm-theme-${chatTheme}` : ''}`;
                  showToast(`Chat Theme: ${chatTheme}`);
                },
              },
              icons.palette(18)
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'icon-btn',
                style: { color: vanishMode ? 'var(--accent)' : undefined },
                title: 'Toggle Private Vanish Mode',
                onClick: () => {
                  vanishMode = !vanishMode;
                  renderVanishBar();
                  showToast(vanishMode ? 'Private Vanish Mode ON' : 'Vanish Mode OFF');
                },
              },
              icons.shield(19)
            )
          )
        );

        typingSlot.innerHTML = '';
        if (data.peer_is_typing) {
          typingSlot.appendChild(h('div', { className: 'typing-pill' }, `${data.peer.username} is typing...`));
        }

        const signature = data.messages.map((m) => `${m.id}:${m.is_liked ? 1 : 0}:${m.is_read ? 1 : 0}`).join(',');
        if (forceScroll || signature !== lastSignature) {
          const shouldStickBottom =
            forceScroll ||
            lastSignature === '' ||
            messagesScroll.scrollHeight - messagesScroll.scrollTop - messagesScroll.clientHeight < 90;

          lastSignature = signature;
          messagesScroll.innerHTML = '';

          if (!data.messages.length) {
            messagesScroll.appendChild(
              h('div', { className: 'empty-state' }, `Say hi to @${data.peer.username}! Double-tap any message to react ❤️`)
            );
          } else {
            for (const m of data.messages) {
              const isMine = store.user && m.sender_id === store.user.id;
              const sharedCard = m.shared_post
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dm-shared-post',
                      onClick: () => openPostDetailModal(m.shared_post.id),
                    },
                    m.shared_post.media_type === 'video'
                      ? h('video', { src: resolveUrl(m.shared_post.media_url), muted: true })
                      : h('img', { src: resolveUrl(m.shared_post.media_url), alt: 'Shared post' }),
                    h(
                      'div',
                      { className: 'dm-shared-post-meta' },
                      h('strong', {}, `@${m.shared_post.author_username}`),
                      m.shared_post.caption
                        ? h('div', { className: 'user-row-sub' }, m.shared_post.caption)
                        : null
                    )
                  )
                : null;

              const storyReplyTag = m.shared_story
                ? h('div', { className: 'dm-story-reply-tag' }, `Replied to @${m.shared_story.author_username}'s story`)
                : null;

              const mediaAttachment = m.media_url
                ? m.media_type === 'video'
                  ? h('video', { src: resolveUrl(m.media_url), className: 'dm-media-video', controls: true, playsInline: true })
                  : m.media_type === 'audio'
                  ? h('audio', { src: resolveUrl(m.media_url), className: 'dm-audio-player', controls: true })
                  : h('img', { src: resolveUrl(m.media_url), className: 'dm-media-img', alt: 'Chat attachment' })
                : null;

              const heartPill = m.is_liked ? h('span', { className: 'dm-heart-pill' }, '❤️') : null;

              const replyBlock = m.replied_message
                ? h('div', { className: 'dm-reply-quote' }, m.replied_message.text || m.replied_message.media_type || 'Message')
                : null;

              const msgActions = h(
                'div',
                { className: 'dm-msg-actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'icon-btn',
                    title: 'Reply',
                    onClick: (e) => {
                      e.stopPropagation();
                      replyToMsg = m;
                      renderReplyBar();
                      msgInput.focus();
                    },
                  },
                  icons.reply(14)
                ),
                isMine
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'icon-btn',
                        title: 'Unsend',
                        onClick: async (e) => {
                          e.stopPropagation();
                          await api.del(`/api/messages/${m.id}`);
                          await fetchMessages(false);
                          loadThreads(searchInput.value.trim());
                        },
                      },
                      icons.trash(13)
                    )
                  : null
              );

              const lastMine = data.messages.filter((x) => store.user && x.sender_id === store.user.id).slice(-1)[0];
              const isSeenReceipt = isMine && lastMine && lastMine.id === m.id && m.is_read;

              const bubbleWrap = h(
                'div',
                { className: `dm-bubble-wrap ${isMine ? 'mine' : 'theirs'}${m.is_vanish ? ' vanish' : ''}` },
                storyReplyTag,
                replyBlock,
                sharedCard,
                mediaAttachment,
                m.text ? h('div', { className: 'dm-bubble' }, m.text) : null,
                heartPill,
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                  h('span', { className: 'post-time' }, `${m.is_vanish ? '🛡️ ' : ''}${formatRelativeTime(m.created_at)}${isSeenReceipt ? ' • Seen' : ''}`),
                  msgActions
                )
              );

              let lastTap = 0;
              const toggleReact = async () => {
                try {
                  if (m.is_liked) {
                    await api.del(`/api/messages/${m.id}/react`);
                  } else {
                    await api.post(`/api/messages/${m.id}/react`);
                  }
                  await fetchMessages(false);
                } catch {
                  // ignore
                }
              };
              bubbleWrap.addEventListener('dblclick', toggleReact);
              bubbleWrap.addEventListener('click', () => {
                const now = Date.now();
                if (now - lastTap < 280) toggleReact();
                lastTap = now;
              });

              messagesScroll.appendChild(bubbleWrap);
            }
          }

          if (shouldStickBottom) {
            messagesScroll.scrollTop = messagesScroll.scrollHeight;
          }
          refreshSession();
        }
      } catch (err) {
        showToast(err.message, true);
      }
    }

    if (pollTimer) clearInterval(pollTimer);
    await fetchMessages(true);
    pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchMessages(false);
      }
    }, 3000);
  }

  let searchDebounce;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => loadThreads(searchInput.value.trim()), 200);
  });

  shell._cleanup = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (recorder && recorder.state === 'recording') {
      recorder.stop();
    }
  };

  loadNotes();
  loadThreads();
  if (activePeer) {
    openThread(activePeer);
  } else {
    renderEmptyChatPane();
  }

  return shell;
}
