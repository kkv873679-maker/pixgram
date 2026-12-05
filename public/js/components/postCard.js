import { api } from '../api.js';
import { resolveUrl } from '../config.js';
import { icons } from '../icons.js';
import { openProfile, openReelsAt, store } from '../state.js';
import {
  formatCount,
  formatRelativeTime,
  h,
  renderAvatar,
  renderUsernameLabel,
  renderVerifiedBadge,
  showToast,
} from '../utils.js';
import {
  openCommentsModal,
  openPostMenuModal,
  openSharePostModal,
} from './modals.js';
import { openAudioPageModal } from './instaExtras.js';
import {
  bindAudioFocusListener,
  claimAudioFocus,
  isFeedSoundEnabled,
  renderEqualizerBars,
  renderMusicCover,
  setFeedSoundEnabled,
  setupTrackAudio,
  subscribeFeedSound,
} from './musicPicker.js';

export function createPostCard(post, { onDelete } = {}) {
  const isOwner = store.user && store.user.id === post.user_id;
  const mediaItems =
    Array.isArray(post.media) && post.media.length > 0
      ? post.media
      : [{ media_url: post.media_url, media_type: post.media_type, position: 0 }];

  const likesText = h('div', { className: 'post-likes' });
  const captionBox = h('div', { className: 'post-caption' });
  const locationSpan = h('span', { className: 'post-location' }, post.location || '');

  let trackAudio = null;
  let musicMetaBtn = null;
  let musicMuteBtn = null;
  let musicEqWrap = null;
  let cardInView = false;

  function syncMusicPill(isPlaying) {
    if (musicMuteBtn) {
      musicMuteBtn.innerHTML = '';
      musicMuteBtn.appendChild(isPlaying ? icons.volumeOn(16) : icons.volumeOff(16));
    }
    if (musicEqWrap) {
      musicEqWrap.innerHTML = '';
      musicEqWrap.appendChild(renderEqualizerBars(isPlaying));
    }
  }

  function playTrackFromCurrentState() {
    if (!trackAudio) return;
    claimAudioFocus(trackAudio);
    trackAudio
      .play()
      .then(() => syncMusicPill(true))
      .catch(() => syncMusicPill(false));
  }

  function togglePostMusic(e) {
    if (e) e.stopPropagation();
    if (!trackAudio) return;
    const nextSound = trackAudio.paused;
    setFeedSoundEnabled(nextSound);
    if (nextSound) {
      playTrackFromCurrentState();
    } else {
      trackAudio.pause();
      syncMusicPill(false);
    }
  }

  if (post.music?.url) {
    trackAudio = setupTrackAudio(post.music.url, post.music.start);
    musicEqWrap = h('span', { style: { display: 'inline-flex', alignItems: 'center' } }, renderEqualizerBars(false));
    musicMetaBtn = h(
      'button',
      {
        type: 'button',
        className: 'post-music-meta',
        title: 'View Audio Page',
        onClick: (e) => {
          e.stopPropagation();
          if (trackAudio) trackAudio.pause();
          openAudioPageModal(post.music);
        },
      },
      renderMusicCover(post.music.cover, 17),
      musicEqWrap,
      h('span', {}, `${post.music.title} • ${post.music.artist}`)
    );
    musicMuteBtn = h(
      'button',
      {
        type: 'button',
        className: 'video-mute-pill',
        ariaLabel: 'Toggle song audio',
        onClick: togglePostMusic,
      },
      icons.volumeOff(16)
    );
    bindAudioFocusListener(trackAudio, () => syncMusicPill(false));
    trackAudio.addEventListener('pause', () => syncMusicPill(false));
  }
  const likeBtn = h('button', {
    type: 'button',
    className: `action-icon-btn${post.is_liked ? ' liked' : ''}`,
    ariaLabel: 'Like post',
  });
  const saveBtn = h('button', {
    type: 'button',
    className: `action-icon-btn${post.is_saved ? ' saved' : ''}`,
    ariaLabel: 'Save post',
  });
  const commentsLink = h('button', {
    type: 'button',
    className: 'post-comments-link',
  });
  const previewCommentsBox = h('div', { className: 'post-preview-comments' });
  const heartBurst = h('div', { className: 'heart-burst' }, icons.heart(true, 76));

  function syncLikesUi() {
    likeBtn.innerHTML = '';
    likeBtn.appendChild(icons.heart(post.is_liked, 24));
    likeBtn.classList.toggle('liked', post.is_liked);
    if (post.hide_likes && !isOwner) {
      likesText.textContent = post.likes_count > 0 ? 'Liked by others' : '0 likes';
    } else {
      likesText.textContent = `${formatCount(post.likes_count)} ${post.likes_count === 1 ? 'like' : 'likes'}`;
    }
  }

  function syncSaveUi() {
    saveBtn.innerHTML = '';
    saveBtn.appendChild(icons.bookmark(post.is_saved, 24));
    saveBtn.classList.toggle('saved', post.is_saved);
  }

  function syncCaptionUi() {
    locationSpan.textContent = post.location || '';
    locationSpan.style.display = post.location ? 'block' : 'none';
    captionBox.innerHTML = '';
    if (post.caption) {
      captionBox.style.display = 'block';
      captionBox.append(
        h(
          'button',
          {
            type: 'button',
            className: 'post-caption-user',
            onClick: () => openProfile(post.author.username),
          },
          post.author.username,
          post.author.is_verified ? renderVerifiedBadge() : null
        ),
        post.caption
      );
    } else {
      captionBox.style.display = 'none';
    }
  }

  function syncCommentsUi() {
    if (post.comments_count > 0) {
      commentsLink.style.display = 'inline-block';
      commentsLink.textContent =
        post.comments_count === 1 ? 'View 1 comment' : `View all ${post.comments_count} comments`;
    } else {
      commentsLink.style.display = 'none';
    }

    previewCommentsBox.innerHTML = '';
    for (const c of post.preview_comments || []) {
      previewCommentsBox.appendChild(
        h(
          'div',
          { className: 'post-preview-comment' },
          h(
            'button',
            {
              type: 'button',
              style: { fontWeight: 700, marginRight: '6px' },
              onClick: () => openProfile(c.username),
            },
            c.username
          ),
          c.text
        )
      );
    }
  }

  async function toggleLike(forceLike = false) {
    if (forceLike && post.is_liked) return;
    const nextLiked = forceLike ? true : !post.is_liked;
    try {
      const res = nextLiked
        ? await api.post(`/api/posts/${post.id}/like`)
        : await api.del(`/api/posts/${post.id}/like`);
      post.is_liked = res.is_liked;
      post.likes_count = res.likes_count;
      syncLikesUi();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  function triggerHeartBurst() {
    heartBurst.classList.remove('animate');
    void heartBurst.offsetWidth;
    heartBurst.classList.add('animate');
  }

  async function toggleSave() {
    const nextSaved = !post.is_saved;
    try {
      const res = nextSaved
        ? await api.post(`/api/posts/${post.id}/save`)
        : await api.del(`/api/posts/${post.id}/save`);
      post.is_saved = res.is_saved;
      syncSaveUi();
      showToast(post.is_saved ? 'Saved to your collection' : 'Removed from saved');
    } catch (err) {
      showToast(err.message, true);
    }
  }

  likeBtn.addEventListener('click', () => toggleLike(false));
  saveBtn.addEventListener('click', toggleSave);

  const openComments = () =>
    openCommentsModal(post, {
      onCountChange: (count) => {
        post.comments_count = count;
        syncCommentsUi();
      },
    });
  commentsLink.addEventListener('click', openComments);

  // Follow inline pill if not following
  const followInlineBtn =
    !isOwner && !post.author.is_following
      ? h(
          'button',
          {
            type: 'button',
            style: { color: 'var(--accent)', fontWeight: 700, fontSize: '13px', marginLeft: '6px' },
            onClick: async () => {
              try {
                const res = await api.post(
                  `/api/users/${encodeURIComponent(post.author.username)}/follow`
                );
                post.author.is_following = res.is_following;
                followInlineBtn.remove();
              } catch (err) {
                showToast(err.message, true);
              }
            },
          },
          '• Follow'
        )
      : null;

    const moreBtn = h(
      'button',
      {
        type: 'button',
        className: 'icon-btn',
        ariaLabel: 'Post options',
        onClick: () =>
          openPostMenuModal(post, {
            onEdited: (updated) => {
              post.caption = updated.caption;
              post.location = updated.location;
              post.comments_disabled = updated.comments_disabled;
              post.hide_likes = updated.hide_likes;
              post.is_pinned = updated.is_pinned;
              syncCaptionUi();
              syncLikesUi();
              syncCommentsDisabledUi();
            },
            onDeleted: (deletedId) => {
              if (onDelete) onDelete(deletedId);
            },
          }),
      },
      icons.moreHorizontal(20)
    );

  // Media / Multi-item Carousel
  const track = h('div', { className: 'carousel-track' });
  const isCarousel = mediaItems.length > 1;
  let activeSlide = 0;

  const counterPill = isCarousel
    ? h('span', { className: 'carousel-counter-pill' }, `1/${mediaItems.length}`)
    : null;
  const dotsWrap = isCarousel ? h('div', { className: 'carousel-dots' }) : null;
  const dotEls = [];

  for (let i = 0; i < mediaItems.length; i += 1) {
    const item = mediaItems[i];
    const slide = h('div', { className: 'carousel-slide', style: { position: 'relative' } });

    if (item.media_type === 'video') {
      const videoEl = h('video', {
        src: resolveUrl(item.media_url),
        className: 'post-media-video',
        muted: true,
        loop: true,
        playsInline: true,
        preload: 'metadata',
      });
      const syncVideoMuteUi = () => {
        if (!muteBtn) return;
        muteBtn.innerHTML = '';
        muteBtn.appendChild(videoEl.muted ? icons.volumeOff(16) : icons.volumeOn(16));
      };
      const muteBtn = !trackAudio
        ? h(
            'button',
            {
              type: 'button',
              className: 'video-mute-pill',
              ariaLabel: 'Toggle sound',
              onClick: (e) => {
                e.stopPropagation();
                const nextEnabled = videoEl.muted;
                setFeedSoundEnabled(nextEnabled);
                videoEl.muted = !nextEnabled;
                syncVideoMuteUi();
              },
            },
            icons.volumeOff(16)
          )
        : null;

      if (!trackAudio) {
        const unsubVideoSound = subscribeFeedSound((enabled) => {
          if (!videoEl.isConnected) {
            unsubVideoSound();
            return;
          }
          if (!enabled) {
            videoEl.muted = true;
            syncVideoMuteUi();
          }
        });
      }

      let lastTap = 0;
      videoEl.addEventListener('click', () => {
        const now = Date.now();
        if (now - lastTap < 280) {
          triggerHeartBurst();
          toggleLike(true);
        } else if (videoEl.paused) {
          videoEl.play().catch(() => {});
        } else {
          videoEl.pause();
        }
        lastTap = now;
      });

      if ('IntersectionObserver' in window) {
        const observer = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (entry.isIntersecting) {
                if (!trackAudio) {
                  videoEl.muted = !isFeedSoundEnabled();
                  syncVideoMuteUi();
                }
                videoEl.play().catch(() => {});
              } else {
                videoEl.pause();
              }
            }
          },
          { threshold: 0.65 }
        );
        observer.observe(videoEl);
      }

      const openReelsShortcut = h(
        'button',
        {
          type: 'button',
          className: 'post-reels-shortcut',
          onClick: (e) => {
            e.stopPropagation();
            videoEl.pause();
            if (trackAudio) trackAudio.pause();
            openReelsAt(post);
          },
        },
        icons.reels(false, 13),
        'Reels ↗'
      );

      slide.append(videoEl, openReelsShortcut, muteBtn);
    } else {
      const imgEl = h('img', {
        src: resolveUrl(item.media_url),
        alt: post.caption || `Photo by ${post.author.username}`,
        className: 'post-media-img',
        loading: 'lazy',
      });

      let lastTap = 0;
      imgEl.addEventListener('click', () => {
        const now = Date.now();
        if (now - lastTap < 280) {
          triggerHeartBurst();
          toggleLike(true);
        }
        lastTap = now;
      });
      imgEl.addEventListener('dblclick', () => {
        triggerHeartBurst();
        toggleLike(true);
      });

      slide.appendChild(imgEl);
    }

    track.appendChild(slide);

    if (isCarousel) {
      const dot = h('span', { className: `carousel-dot${i === 0 ? ' active' : ''}` });
      dotEls.push(dot);
      dotsWrap.appendChild(dot);
    }
  }

  let prevArrow = null;
  let nextArrow = null;

  function syncCarouselIndicators(idx) {
    activeSlide = idx;
    if (counterPill) counterPill.textContent = `${idx + 1}/${mediaItems.length}`;
    dotEls.forEach((d, i) => d.classList.toggle('active', i === idx));
    if (prevArrow) prevArrow.style.display = idx > 0 ? 'flex' : 'none';
    if (nextArrow) nextArrow.style.display = idx < mediaItems.length - 1 ? 'flex' : 'none';
  }

  if (isCarousel) {
    track.addEventListener('scroll', () => {
      const w = track.clientWidth || 1;
      const idx = Math.round(track.scrollLeft / w);
      if (idx !== activeSlide && idx >= 0 && idx < mediaItems.length) {
        syncCarouselIndicators(idx);
      }
    });

    prevArrow = h(
      'button',
      {
        type: 'button',
        className: 'carousel-arrow prev',
        style: { display: 'none' },
        onClick: (e) => {
          e.stopPropagation();
          const target = Math.max(0, activeSlide - 1);
          track.scrollTo({ left: target * track.clientWidth, behavior: 'smooth' });
        },
      },
      icons.chevronLeft(16)
    );
    nextArrow = h(
      'button',
      {
        type: 'button',
        className: 'carousel-arrow next',
        onClick: (e) => {
          e.stopPropagation();
          const target = Math.min(mediaItems.length - 1, activeSlide + 1);
          track.scrollTo({ left: target * track.clientWidth, behavior: 'smooth' });
        },
      },
      icons.chevronRight(16)
    );
  }

  const taggedList = Array.isArray(post.tagged_users) ? post.tagged_users : [];
  let tagsVisible = false;
  const tagChipsPopup = taggedList.length
    ? h(
        'div',
        { className: 'tagged-popup', style: { display: 'none' } },
        ...taggedList.map((uname) =>
          h(
            'button',
            {
              type: 'button',
              className: 'tagged-chip',
              onClick: (e) => {
                e.stopPropagation();
                openProfile(uname);
              },
            },
            `@${uname}`
          )
        )
      )
    : null;
  const tagBadgeBtn = taggedList.length
    ? h(
        'button',
        {
          type: 'button',
          className: 'tag-badge-pill',
          title: 'Tagged accounts',
          onClick: (e) => {
            e.stopPropagation();
            tagsVisible = !tagsVisible;
            if (tagChipsPopup) tagChipsPopup.style.display = tagsVisible ? 'flex' : 'none';
          },
        },
        icons.tagUser(14)
      )
    : null;

  const mediaWrap = h(
    'div',
    { className: 'post-media-wrap' },
    track,
    counterPill,
    prevArrow,
    nextArrow,
    musicMuteBtn,
    tagBadgeBtn,
    tagChipsPopup,
    heartBurst
  );

  let viewTracked = false;
  if ('IntersectionObserver' in window) {
    const viewObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && !viewTracked) {
            viewTracked = true;
            api.post(`/api/posts/${post.id}/view`).catch(() => {});
            viewObserver.disconnect();
          }
        }
      },
      { threshold: 0.6 }
    );
    viewObserver.observe(mediaWrap);
  }

  if (trackAudio) {
    const unsubSound = subscribeFeedSound((enabled) => {
      if (!mediaWrap.isConnected) {
        unsubSound();
        trackAudio.pause();
        return;
      }
      if (!enabled) {
        trackAudio.pause();
        syncMusicPill(false);
      } else if (cardInView) {
        playTrackFromCurrentState();
      }
    });

    trackAudio.addEventListener('timeupdate', () => {
      if (!mediaWrap.isConnected && !trackAudio.paused) {
        unsubSound();
        trackAudio.pause();
      }
    });
    if ('IntersectionObserver' in window) {
      const musicObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            cardInView = entry.isIntersecting;
            if (entry.isIntersecting && isFeedSoundEnabled()) {
              playTrackFromCurrentState();
            } else if (!entry.isIntersecting && !trackAudio.paused) {
              trackAudio.pause();
            }
          }
        },
        { threshold: 0.55 }
      );
      musicObserver.observe(mediaWrap);
    }
  }

  // Inline comment composer
  const commentInput = h('input', {
    type: 'text',
    placeholder: 'Add a comment...',
    maxLength: 500,
  });
  const postCommentBtn = h('button', { type: 'submit', disabled: true }, 'Post');
  commentInput.addEventListener('input', () => {
    postCommentBtn.disabled = !commentInput.value.trim();
  });

  const inlineCommentForm = h(
    'form',
    {
      className: 'post-inline-comment',
      onSubmit: async (e) => {
        e.preventDefault();
        const text = commentInput.value.trim();
        if (!text) return;
        postCommentBtn.disabled = true;
        try {
          const res = await api.post(`/api/posts/${post.id}/comments`, { text });
          commentInput.value = '';
          post.comments_count = res.comments_count;
          post.preview_comments = [...(post.preview_comments || []), res.comment].slice(-2);
          syncCommentsUi();
        } catch (err) {
          showToast(err.message, true);
        } finally {
          postCommentBtn.disabled = !commentInput.value.trim();
        }
      },
    },
    commentInput,
    postCommentBtn
  );

  const commentsDisabledNote = h(
    'div',
    {
      className: 'user-row-sub',
      style: { padding: '8px 14px 12px', borderTop: '1px solid var(--border-subtle)', display: 'none' },
    },
    'Comments are turned off.'
  );
  function syncCommentsDisabledUi() {
    inlineCommentForm.style.display = post.comments_disabled ? 'none' : 'flex';
    commentsDisabledNote.style.display = post.comments_disabled ? 'block' : 'none';
  }

  syncLikesUi();
  syncSaveUi();
  syncCaptionUi();
  syncCommentsUi();
  syncCommentsDisabledUi();

  return h(
    'article',
    { className: 'post-card' },
    h(
      'div',
      { className: 'post-header' },
      h(
        'div',
        { className: 'post-author' },
        h(
          'button',
          { type: 'button', onClick: () => openProfile(post.author.username) },
          renderAvatar(post.author.avatar_url, 32, {
            ring: Boolean(post.author.has_active_story),
            seen: post.author.has_active_story && !post.author.has_unseen_story,
          })
        ),
        h(
          'div',
          { className: 'post-author-meta' },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center' } },
            renderUsernameLabel(post.author, openProfile),
            post.is_pinned ? h('span', { className: 'pin-tag', title: 'Pinned' }, '📌') : null,
            followInlineBtn
          ),
          locationSpan,
          musicMetaBtn
        )
      ),
      moreBtn
    ),
    mediaWrap,
    dotsWrap,
    h(
      'div',
      { className: 'post-actions' },
      h(
        'div',
        { className: 'post-actions-left' },
        likeBtn,
        h(
          'button',
          { type: 'button', className: 'action-icon-btn', ariaLabel: 'Comments', onClick: openComments },
          icons.comment(24)
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'action-icon-btn',
            ariaLabel: 'Share post',
            onClick: () => openSharePostModal(post),
          },
          icons.send(24)
        )
      ),
      saveBtn
    ),
    h(
      'div',
      { className: 'post-body' },
      likesText,
      captionBox,
      commentsLink,
      previewCommentsBox,
      h('div', { className: 'post-time' }, formatRelativeTime(post.created_at))
    ),
    inlineCommentForm,
    commentsDisabledNote
  );
}
