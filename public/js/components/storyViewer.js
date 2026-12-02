import { api } from '../api.js';
import { resolveUrl } from '../config.js';
import { icons } from '../icons.js';
import { openProfile, store } from '../state.js';
import {
  formatRelativeTime,
  h,
  renderAvatar,
  renderVerifiedBadge,
  showToast,
} from '../utils.js';
import { createModalShell } from './modals.js';
import { claimAudioFocus, setupTrackAudio } from './musicPicker.js';

export function openStoryViewer(groups, startGroupIndex = 0, { isHighlight = false, onUpdate } = {}) {
  const storyRoot = document.getElementById('story-root');
  if (!storyRoot || !groups.length) return;

  let groupIdx = Math.max(0, Math.min(startGroupIndex, groups.length - 1));
  let itemIdx = 0;

  // Start at first unseen story in the selected group if any
  if (!isHighlight) {
    const firstUnseen = groups[groupIdx].stories.findIndex((s) => !s.is_viewed);
    if (firstUnseen >= 0) itemIdx = firstUnseen;
  }

  let rafId = null;
  let paused = false;
  let startTime = 0;
  let elapsedBeforePause = 0;
  let durationMs = 5000;
  let activeVideo = null;
  let activeAudio = null;
  let storyMusicMuted = false;

  const overlay = h('div', { className: 'story-viewer-overlay' });
  const frame = h('div', { className: 'story-viewer-frame' });
  overlay.appendChild(frame);

  function stopStoryAudio() {
    if (activeAudio) {
      activeAudio.pause();
      activeAudio = null;
    }
  }

  function closeViewer() {
    if (rafId) cancelAnimationFrame(rafId);
    if (activeVideo) {
      activeVideo.pause();
      activeVideo = null;
    }
    stopStoryAudio();
    document.removeEventListener('keydown', onKeyDown);
    overlay.remove();
    if (onUpdate) onUpdate();
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') closeViewer();
    if (e.key === 'ArrowRight') nextItem();
    if (e.key === 'ArrowLeft') prevItem();
  }
  document.addEventListener('keydown', onKeyDown);

  function nextItem() {
    const curGroup = groups[groupIdx];
    if (itemIdx < curGroup.stories.length - 1) {
      itemIdx += 1;
      renderCurrent();
    } else if (groupIdx < groups.length - 1) {
      groupIdx += 1;
      itemIdx = 0;
      renderCurrent();
    } else {
      closeViewer();
    }
  }

  function prevItem() {
    if (itemIdx > 0) {
      itemIdx -= 1;
      renderCurrent();
    } else if (groupIdx > 0) {
      groupIdx -= 1;
      itemIdx = Math.max(0, groups[groupIdx].stories.length - 1);
      renderCurrent();
    } else {
      itemIdx = 0;
      renderCurrent();
    }
  }

  function setPaused(nextPaused) {
    if (paused === nextPaused) return;
    paused = nextPaused;
    if (paused) {
      elapsedBeforePause += performance.now() - startTime;
      if (activeVideo) activeVideo.pause();
      if (activeAudio) activeAudio.pause();
    } else {
      startTime = performance.now();
      if (activeVideo) activeVideo.play().catch(() => {});
      if (activeAudio && !storyMusicMuted) activeAudio.play().catch(() => {});
    }
  }

  function renderCurrent() {
    if (rafId) cancelAnimationFrame(rafId);
    if (activeVideo) {
      activeVideo.pause();
      activeVideo = null;
    }
    stopStoryAudio();
    paused = false;
    elapsedBeforePause = 0;
    durationMs = 5000;

    const group = groups[groupIdx];
    const item = group?.stories[itemIdx];
    if (!group || !item) {
      closeViewer();
      return;
    }

    if (!isHighlight && !item.is_viewed) {
      item.is_viewed = true;
      group.has_unseen = group.stories.some((s) => !s.is_viewed);
      api.post(`/api/stories/${item.id}/view`).catch(() => {});
    }

    frame.innerHTML = '';

    // Segmented progress row
    const fills = [];
    const progressRow = h('div', { className: 'story-progress-row' });
    group.stories.forEach((_, idx) => {
      const fill = h('div', {
        className: 'story-progress-fill',
        style: { width: idx < itemIdx ? '100%' : '0%' },
      });
      fills.push(fill);
      progressRow.appendChild(h('div', { className: 'story-progress-track' }, fill));
    });

    const isSelf = store.user && store.user.id === group.user.id;

    // Header bar
    const headerBar = h(
      'div',
      { className: 'story-header-bar' },
      h(
        'button',
        {
          type: 'button',
          style: { display: 'flex', alignItems: 'center', gap: '8px', color: '#fff', fontWeight: 700 },
          onClick: () => {
            closeViewer();
            openProfile(group.user.username);
          },
        },
        renderAvatar(group.user.avatar_url, 32),
        group.user.username,
        group.user.is_verified ? renderVerifiedBadge() : null,
        h(
          'span',
          { style: { fontWeight: 400, opacity: 0.78, fontSize: '12px', marginLeft: '4px' } },
          formatRelativeTime(item.created_at)
        )
      ),
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: '4px' } },
        isSelf && !isHighlight
          ? h(
              'button',
              {
                type: 'button',
                className: 'icon-btn',
                style: { color: '#fff' },
                title: 'Delete story',
                onClick: async () => {
                  setPaused(true);
                  try {
                    await api.del(`/api/stories/${item.id}`);
                    group.stories.splice(itemIdx, 1);
                    showToast('Story deleted');
                    if (group.stories.length === 0) {
                      groups.splice(groupIdx, 1);
                      if (groups.length === 0) {
                        closeViewer();
                        return;
                      }
                      groupIdx = Math.min(groupIdx, groups.length - 1);
                      itemIdx = 0;
                    } else {
                      itemIdx = Math.min(itemIdx, group.stories.length - 1);
                    }
                    renderCurrent();
                  } catch (err) {
                    showToast(err.message, true);
                    setPaused(false);
                  }
                },
              },
              icons.trash(18)
            )
          : null,
        h(
          'button',
          {
            type: 'button',
            className: 'icon-btn',
            style: { color: '#fff' },
            onClick: closeViewer,
          },
          icons.close(22)
        )
      )
    );

    // Media stage
    const stage = h('div', { className: 'story-media-stage' });
    if (item.media_type === 'video') {
      const vid = h('video', {
        src: resolveUrl(item.media_url),
        playsInline: true,
        autoplay: true,
        muted: Boolean(item.music?.url),
      });
      activeVideo = vid;
      vid.addEventListener('loadedmetadata', () => {
        if (vid.duration && Number.isFinite(vid.duration)) {
          durationMs = Math.min(Math.max(vid.duration * 1000, 3000), 30000);
        }
      });
      vid.addEventListener('ended', nextItem);
      vid.play().catch(() => {
        vid.muted = true;
        vid.play().catch(() => {});
      });
      stage.appendChild(vid);
    } else {
      stage.appendChild(h('img', { src: resolveUrl(item.media_url), alt: 'Story' }));
    }

    let storyMusicPill = null;
    if (item.music?.url) {
      const audio = setupTrackAudio(item.music.url, item.music.start);
      activeAudio = audio;
      const disc = h('span', { className: 'music-disc' }, icons.music(12));
      const stateIcon = h('span', {}, storyMusicMuted ? icons.volumeOff(13) : icons.volumeOn(13));
      const syncAudioUi = (playing) => {
        disc.classList.toggle('spinning', playing);
        stateIcon.innerHTML = '';
        stateIcon.appendChild(playing ? icons.volumeOn(13) : icons.volumeOff(13));
      };
      storyMusicPill = h(
        'button',
        {
          type: 'button',
          className: 'story-music-pill',
          onClick: (e) => {
            e.stopPropagation();
            if (!activeAudio) return;
            if (activeAudio.paused || storyMusicMuted) {
              storyMusicMuted = false;
              claimAudioFocus(activeAudio);
              activeAudio
                .play()
                .then(() => syncAudioUi(true))
                .catch(() => syncAudioUi(false));
            } else {
              storyMusicMuted = true;
              activeAudio.pause();
              syncAudioUi(false);
            }
          },
        },
        disc,
        h('span', { className: 'story-music-text' }, `${item.music.title} • ${item.music.artist}`),
        stateIcon
      );
      if (!storyMusicMuted) {
        claimAudioFocus(audio);
        audio
          .play()
          .then(() => syncAudioUi(true))
          .catch(() => {
            storyMusicMuted = true;
            syncAudioUi(false);
          });
      }
    }

    if (item.caption_text) {
      stage.appendChild(h('div', { className: 'story-caption-pill' }, item.caption_text));
    }

    const leftZone = h('div', {
      className: 'story-tap-left',
      onPointerDown: () => setPaused(true),
      onPointerUp: () => setPaused(false),
      onClick: prevItem,
    });
    const rightZone = h('div', {
      className: 'story-tap-right',
      onPointerDown: () => setPaused(true),
      onPointerUp: () => setPaused(false),
      onClick: nextItem,
    });

    // Footer bar (Viewers for self, Reply + Quick emoji for others)
    let footerBar = null;
    if (isSelf && !isHighlight) {
      footerBar = h(
        'div',
        { className: 'story-footer-bar' },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            style: { background: 'rgba(255,255,255,0.18)', color: '#fff' },
            onClick: async () => {
              setPaused(true);
              try {
                const res = await api.get(`/api/stories/${item.id}/viewers`);
                const list = h('div');
                if (!res.viewers.length) {
                  list.appendChild(h('div', { className: 'empty-state' }, 'No viewers yet.'));
                } else {
                  for (const v of res.viewers) {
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
                              closeViewer();
                              openProfile(v.username);
                            },
                          },
                          renderAvatar(v.avatar_url, 36),
                          h('span', { style: { fontWeight: 700 } }, v.username)
                        ),
                        h('span', { className: 'post-time', style: { marginTop: 0 } }, formatRelativeTime(v.viewed_at))
                      )
                    );
                  }
                }
                createModalShell(`Viewers (${res.viewers.length})`, list);
              } catch (err) {
                showToast(err.message, true);
              }
            },
          },
          icons.eye(16),
          `Seen by ${item.views_count || 0}`
        )
      );
    } else if (!isSelf && !isHighlight) {
      const replyInput = h('input', {
        type: 'text',
        className: 'story-reply-input',
        placeholder: `Reply to ${group.user.username}...`,
        maxLength: 500,
        onFocus: () => setPaused(true),
        onBlur: () => setPaused(false),
      });

      const sendStoryReply = async (text) => {
        if (!text) return;
        try {
          await api.post(`/api/stories/${item.id}/reply`, { text });
          replyInput.value = '';
          showToast(`Sent to @${group.user.username}`);
        } catch (err) {
          showToast(err.message, true);
        }
      };

      const form = h(
        'form',
        {
          style: { display: 'flex', flex: 1, gap: '8px', alignItems: 'center' },
          onSubmit: (e) => {
            e.preventDefault();
            sendStoryReply(replyInput.value.trim());
          },
        },
        replyInput,
        h(
          'button',
          { type: 'submit', className: 'icon-btn', style: { color: '#fff' }, ariaLabel: 'Send reply' },
          icons.send(20)
        )
      );

      footerBar = h(
        'div',
        { className: 'story-footer-bar' },
        form,
        ...['❤️', '🔥', '😍'].map((emoji) =>
          h(
            'button',
            {
              type: 'button',
              className: 'story-react-btn',
              onClick: () => sendStoryReply(emoji),
            },
            emoji
          )
        )
      );
    }

    frame.append(progressRow, headerBar, storyMusicPill, stage, leftZone, rightZone, footerBar);

    startTime = performance.now();
    const activeFill = fills[itemIdx];
    function tick(nowTs) {
      if (!paused) {
        const elapsed = elapsedBeforePause + (nowTs - startTime);
        const pct = Math.min(100, (elapsed / durationMs) * 100);
        activeFill.style.width = `${pct}%`;
        if (elapsed >= durationMs && item.media_type !== 'video') {
          nextItem();
          return;
        }
      }
      rafId = requestAnimationFrame(tick);
    }
    rafId = requestAnimationFrame(tick);
  }

  storyRoot.innerHTML = '';
  storyRoot.appendChild(overlay);
  renderCurrent();
}
