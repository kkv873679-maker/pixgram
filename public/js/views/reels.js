import { api } from '../api.js';
import { openAudioPageModal } from '../components/instaExtras.js';
import { openCommentsModal, openSharePostModal } from '../components/modals.js';
import {
  claimAudioFocus,
  isFeedSoundEnabled,
  renderEqualizerBars,
  renderMusicCover,
  setFeedSoundEnabled,
  setupTrackAudio,
} from '../components/musicPicker.js';
import { resolveUrl } from '../config.js';
import { icons } from '../icons.js';
import { navigate, openProfile, store } from '../state.js';
import {
  formatCount,
  h,
  renderAvatar,
  renderVerifiedBadge,
  showToast,
} from '../utils.js';

const REELS_CATEGORIES = [
  { id: 'for_you', label: 'For You' },
  { id: 'trending', label: 'Trending' },
  { id: 'following', label: 'Following' },
  { id: 'comedy', label: 'Comedy' },
  { id: 'music', label: 'Music' },
  { id: 'travel', label: 'Travel' },
  { id: 'cars', label: 'Cars' },
  { id: 'fitness', label: 'Fitness' },
  { id: 'tech', label: 'Tech' },
];

const LS_GLOBAL_LIKES = 'pg_global_reel_likes';
const LS_GLOBAL_SAVES = 'pg_global_reel_saves';

function loadLocalSet(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '[]');
    return new Set(Array.isArray(raw) ? raw : []);
  } catch {
    return new Set();
  }
}

function saveLocalSet(key, set) {
  try {
    localStorage.setItem(key, JSON.stringify(Array.from(set).slice(-300)));
  } catch {
    // ignore storage limits
  }
}

export function renderReelsView() {
  const initialStartId = store.activeReelId || 0;
  const initialCustomList = Array.isArray(store.activeReelList) ? store.activeReelList : null;
  store.activeReelId = null;
  store.activeReelList = null;

  let isMuted = !isFeedSoundEnabled();
  let autoNext = false;
  let activeCategory = 'for_you';
  let activeQuery = '';
  let currentPage = 1;
  let hasMore = true;
  let loading = false;
  let searchOpen = false;
  let loadSeq = 0;

  const globalLikes = loadLocalSet(LS_GLOBAL_LIKES);
  const globalSaves = loadLocalSet(LS_GLOBAL_SAVES);
  const renderedIds = new Set();
  const reelItems = [];

  const stage = h('div', { className: 'reels-stage' });
  const container = h('div', { className: 'reels-container' });

  // Top HUD (Back, Title, Categories, Quick Search, Create Reel)
  const backBtn = initialStartId
    ? h(
        'button',
        {
          type: 'button',
          className: 'reels-hud-icon-btn',
          ariaLabel: 'Back',
          onClick: () => window.history.back(),
        },
        icons.back ? icons.back(18) : '←'
      )
    : null;

  const searchInput = h('input', {
    type: 'search',
    className: 'reels-search-input',
    placeholder: 'Search world reels (comedy, travel, cars, music...)',
  });
  const searchForm = h(
    'form',
    {
      className: 'reels-search-form',
      style: { display: 'none' },
      onSubmit: (e) => {
        e.preventDefault();
        activeQuery = searchInput.value.trim();
        resetAndLoad();
      },
    },
    searchInput,
    h(
      'button',
      { type: 'submit', className: 'reels-hud-icon-btn', ariaLabel: 'Go' },
      'Go'
    )
  );

  const searchToggleBtn = h(
    'button',
    {
      type: 'button',
      className: 'reels-hud-icon-btn',
      ariaLabel: 'Search Reels',
      onClick: () => {
        searchOpen = !searchOpen;
        searchForm.style.display = searchOpen ? 'flex' : 'none';
        if (searchOpen) searchInput.focus();
        else if (activeQuery) {
          activeQuery = '';
          searchInput.value = '';
          resetAndLoad();
        }
      },
    },
    icons.search(17)
  );

  const createReelBtn = h(
    'button',
    {
      type: 'button',
      className: 'reels-hud-icon-btn',
      ariaLabel: 'Create Reel',
      onClick: () => navigate('/create'),
    },
    icons.camera(18)
  );

  const chipsBar = h('div', { className: 'reels-chips-bar' });
  function renderChips() {
    chipsBar.innerHTML = '';
    for (const cat of REELS_CATEGORIES) {
      chipsBar.appendChild(
        h(
          'button',
          {
            type: 'button',
            className: `reels-chip${activeCategory === cat.id && !activeQuery ? ' active' : ''}`,
            onClick: () => {
              activeCategory = cat.id;
              activeQuery = '';
              searchInput.value = '';
              renderChips();
              resetAndLoad();
            },
          },
          cat.label
        )
      );
    }
  }
  renderChips();

  const hud = h(
    'div',
    { className: 'reels-top-hud' },
    h(
      'div',
      { className: 'reels-hud-row' },
      h(
        'div',
        { className: 'reels-hud-title' },
        backBtn,
        h('span', {}, 'Reels')
      ),
      h('div', { style: { display: 'flex', gap: '8px' } }, searchToggleBtn, createReelBtn)
    ),
    searchForm,
    chipsBar
  );

  stage.append(hud, container);

  function pauseAllReels() {
    for (const item of reelItems) {
      if (item.isYouTube && item.iframeEl) {
        item.iframeEl.src = 'about:blank';
        continue;
      }
      if (item.videoEl && !item.videoEl.paused) item.videoEl.pause();
      if (item.trackAudio && !item.trackAudio.paused) item.trackAudio.pause();
    }
  }

  function ytEmbedSrc(videoId) {
    return `https://www.youtube.com/embed/${encodeURIComponent(videoId)}?autoplay=1&mute=${isMuted ? 1 : 0}&playsinline=1&rel=0&loop=1&playlist=${encodeURIComponent(videoId)}&enablejsapi=1`;
  }

  const observer =
    'IntersectionObserver' in window
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              const target = entry.target;
              const idx = reelItems.findIndex((r) => r.observeEl === target);
              const entryItem = idx >= 0 ? reelItems[idx] : null;
              if (!entryItem) continue;
              const trackAudio = entryItem.trackAudio || null;
              if (entry.isIntersecting) {
                if (!entryItem.viewed && !entryItem.isGlobal) {
                  entryItem.viewed = true;
                  api.post(`/api/posts/${entryItem.postId}/view`).catch(() => {});
                }
                if (entryItem.isYouTube && entryItem.iframeEl) {
                  const nextSrc = ytEmbedSrc(entryItem.youtubeId);
                  if (entryItem.iframeEl.src !== nextSrc) {
                    entryItem.iframeEl.src = nextSrc;
                  }
                } else if (entryItem.videoEl) {
                  entryItem.videoEl.muted = trackAudio ? true : isMuted;
                  entryItem.videoEl.play().catch(() => {});
                  if (trackAudio) {
                    if (!isMuted) {
                      claimAudioFocus(trackAudio);
                      trackAudio.play().catch(() => {});
                    } else {
                      trackAudio.pause();
                    }
                  }
                }
                if (reelItems[idx + 1]?.videoEl) {
                  reelItems[idx + 1].videoEl.preload = 'auto';
                }
                if (idx >= reelItems.length - 2 && hasMore && !loading) {
                  loadPage(currentPage + 1, { append: true });
                }
              } else {
                if (entryItem.isYouTube && entryItem.iframeEl) {
                  if (entryItem.iframeEl.src !== 'about:blank') entryItem.iframeEl.src = 'about:blank';
                } else if (entryItem.videoEl) {
                  entryItem.videoEl.pause();
                  if (trackAudio) trackAudio.pause();
                }
              }
            }
          },
          { root: container, threshold: 0.7 }
        )
      : null;

  function buildReelSlide(post) {
    const isGlobal = Boolean(post.is_global);
    const globalKey = String(post.id);
    if (isGlobal) {
      post.is_liked = globalLikes.has(globalKey);
      post.is_saved = globalSaves.has(globalKey);
    }

    const isWide = Number(post.width || 0) > Number(post.height || 0) * 1.15;
    let fitContain = isWide;
    const isYouTube = post.media_type === 'youtube' && Boolean(post.youtube_id);

    const ambientImg = post.poster_url
      ? h('img', { src: post.poster_url, alt: '', className: 'reel-ambient-bg' })
      : null;

    const trackAudio = !isGlobal && post.music?.url ? setupTrackAudio(post.music.url, post.music.start) : null;
    const iframeEl = isYouTube
      ? h('iframe', {
          className: 'reel-iframe',
          src: 'about:blank',
          title: post.caption || 'YouTube Short',
          allow: 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture',
          allowFullscreen: true,
        })
      : null;
    const iframeWrap = isYouTube ? h('div', { className: 'reel-iframe-wrap' }, iframeEl) : null;

    const videoEl = !isYouTube
      ? h('video', {
          src: isGlobal ? post.media_url : resolveUrl(post.media_url),
          poster: post.poster_url || undefined,
          className: `reel-video${fitContain ? ' fit-contain' : ''}`,
          loop: !autoNext,
          muted: trackAudio ? true : isMuted,
          playsInline: true,
          preload: 'metadata',
        })
      : h('div', { style: { display: 'none' } });

    if (!isYouTube) {
      videoEl.addEventListener('loadedmetadata', () => {
        if (!post.width && videoEl.videoWidth > videoEl.videoHeight * 1.15) {
          fitContain = true;
          videoEl.classList.add('fit-contain');
        }
      });
    }

    const errorHint = h(
      'div',
      {
        style: {
          position: 'absolute',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          background: 'rgba(0,0,0,0.68)',
          color: '#fff',
          padding: '10px 14px',
          borderRadius: '12px',
          fontSize: '12px',
          display: 'none',
          textAlign: 'center',
          zIndex: 5,
        },
      },
      'Video loading slow · Swipe down for next ⇣'
    );
    if (!isYouTube) {
      videoEl.addEventListener('error', () => {
        errorHint.style.display = 'block';
      });
    }

    const observeEl = isYouTube ? iframeWrap : videoEl;
    const reelEntry = {
      observeEl,
      videoEl: isYouTube ? null : videoEl,
      iframeEl,
      isYouTube,
      youtubeId: post.youtube_id || '',
      trackAudio,
      postId: post.id,
      isGlobal,
      viewed: false,
    };
    reelItems.push(reelEntry);

    const progressFill = h('div', { className: 'reel-progress-fill' });
    const progressBar = h('div', { className: 'reel-progress-bar' }, progressFill);
    if (!isYouTube) {
      videoEl.addEventListener('timeupdate', () => {
        if (videoEl.duration && Number.isFinite(videoEl.duration)) {
          progressFill.style.width = `${(videoEl.currentTime / videoEl.duration) * 100}%`;
        }
      });
    }

    const seekAtClientX = (clientX) => {
      if (!videoEl.duration || !Number.isFinite(videoEl.duration)) return;
      const rect = progressBar.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / (rect.width || 1)));
      videoEl.currentTime = ratio * videoEl.duration;
      progressFill.style.width = `${ratio * 100}%`;
    };
    let scrubbing = false;
    progressBar.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      scrubbing = true;
      seekAtClientX(e.clientX);
    });
    progressBar.addEventListener('pointermove', (e) => {
      if (scrubbing) seekAtClientX(e.clientX);
    });
    progressBar.addEventListener('pointerup', () => { scrubbing = false; });
    progressBar.addEventListener('pointercancel', () => { scrubbing = false; });

    const playIndicator = h(
      'div',
      { className: 'reel-play-indicator', style: { display: 'none' } },
      icons.play(28)
    );
    const heartBurst = h('div', { className: 'heart-burst' }, icons.heart(true, 86));

    const likeCountSpan = h('span', {}, formatCount((post.likes_count || 0) + (isGlobal && post.is_liked ? 1 : 0)));
    const likeIconWrap = h('span', {}, icons.heart(post.is_liked, 28));
    const likeBtn = h(
      'button',
      {
        type: 'button',
        className: `reel-rail-btn${post.is_liked ? ' liked' : ''}`,
      },
      likeIconWrap,
      likeCountSpan
    );

    async function setLike(forceLike = false) {
      if (forceLike && post.is_liked) return;
      const nextLiked = forceLike ? true : !post.is_liked;
      if (isGlobal) {
        post.is_liked = nextLiked;
        if (nextLiked) globalLikes.add(globalKey);
        else globalLikes.delete(globalKey);
        saveLocalSet(LS_GLOBAL_LIKES, globalLikes);
        likeBtn.classList.toggle('liked', post.is_liked);
        likeIconWrap.innerHTML = '';
        likeIconWrap.appendChild(icons.heart(post.is_liked, 28));
        likeCountSpan.textContent = formatCount((post.likes_count || 0) + (post.is_liked ? 1 : 0));
        return;
      }
      try {
        const res = nextLiked
          ? await api.post(`/api/posts/${post.id}/like`)
          : await api.del(`/api/posts/${post.id}/like`);
        post.is_liked = res.is_liked;
        post.likes_count = res.likes_count;
        likeBtn.classList.toggle('liked', post.is_liked);
        likeIconWrap.innerHTML = '';
        likeIconWrap.appendChild(icons.heart(post.is_liked, 28));
        likeCountSpan.textContent = formatCount(post.likes_count);
      } catch (err) {
        showToast(err.message, true);
      }
    }

    likeBtn.addEventListener('click', () => setLike(false));

    let lastTap = 0;
    let singleTapTimer = null;
    let holdTimer = null;
    let didHold = false;
    let wasPausedBeforeHold = false;

    videoEl.addEventListener('pointerdown', () => {
      didHold = false;
      holdTimer = setTimeout(() => {
        didHold = true;
        wasPausedBeforeHold = videoEl.paused;
        if (!videoEl.paused) {
          videoEl.pause();
          if (trackAudio) trackAudio.pause();
        }
        slide.classList.add('clean-hold');
      }, 240);
    });
    const endHold = () => {
      clearTimeout(holdTimer);
      if (didHold) {
        slide.classList.remove('clean-hold');
        if (!wasPausedBeforeHold) {
          videoEl.play().catch(() => {});
          if (trackAudio && !isMuted) trackAudio.play().catch(() => {});
        }
      }
    };
    videoEl.addEventListener('pointerup', endHold);
    videoEl.addEventListener('pointercancel', endHold);

    videoEl.addEventListener('click', () => {
      if (didHold) {
        didHold = false;
        return;
      }
      const now = Date.now();
      if (now - lastTap < 280) {
        clearTimeout(singleTapTimer);
        heartBurst.classList.remove('animate');
        void heartBurst.offsetWidth;
        heartBurst.classList.add('animate');
        setLike(true);
      } else {
        singleTapTimer = setTimeout(() => {
          if (videoEl.paused) {
            videoEl.play().catch(() => {});
            if (trackAudio && !isMuted) {
              claimAudioFocus(trackAudio);
              trackAudio.play().catch(() => {});
            }
            playIndicator.style.display = 'none';
          } else {
            videoEl.pause();
            if (trackAudio) trackAudio.pause();
            playIndicator.style.display = 'flex';
          }
        }, 220);
      }
      lastTap = now;
    });

    const commentCountSpan = h('span', {}, formatCount(post.comments_count || 0));
    const commentBtn = h(
      'button',
      {
        type: 'button',
        className: 'reel-rail-btn',
        onClick: () => {
          if (isGlobal) {
            showToast(`World Discovery Reel by ${post.author?.full_name || 'Creator'} 🌐`);
            return;
          }
          openCommentsModal(post, {
            onCountChange: (count) => {
              post.comments_count = count;
              commentCountSpan.textContent = formatCount(count);
            },
          });
        },
      },
      icons.comment(26),
      commentCountSpan
    );

    const saveIconWrap = h('span', {}, icons.bookmark(post.is_saved, 25));
    const saveBtn = h(
      'button',
      {
        type: 'button',
        className: 'reel-rail-btn',
        onClick: async () => {
          if (isGlobal) {
            post.is_saved = !post.is_saved;
            if (post.is_saved) globalSaves.add(globalKey);
            else globalSaves.delete(globalKey);
            saveLocalSet(LS_GLOBAL_SAVES, globalSaves);
            saveIconWrap.innerHTML = '';
            saveIconWrap.appendChild(icons.bookmark(post.is_saved, 25));
            showToast(post.is_saved ? 'Bookmarked World Reel' : 'Removed bookmark');
            return;
          }
          try {
            const res = post.is_saved
              ? await api.del(`/api/posts/${post.id}/save`)
              : await api.post(`/api/posts/${post.id}/save`);
            post.is_saved = res.is_saved;
            saveIconWrap.innerHTML = '';
            saveIconWrap.appendChild(icons.bookmark(post.is_saved, 25));
            showToast(post.is_saved ? 'Saved Reel' : 'Removed from saved');
          } catch (err) {
            showToast(err.message, true);
          }
        },
      },
      saveIconWrap
    );

    const shareBtn = h(
      'button',
      {
        type: 'button',
        className: 'reel-rail-btn',
        onClick: async () => {
          if (!isGlobal) {
            openSharePostModal(post);
            return;
          }
          const shareUrl = post.external_url || post.media_url;
          if (navigator.share) {
            navigator.share({ title: post.caption || 'PixGram World Reel', url: shareUrl }).catch(() => {});
          } else if (navigator.clipboard) {
            await navigator.clipboard.writeText(shareUrl).catch(() => {});
            showToast('World Reel link copied!');
          }
        },
      },
      icons.send(25),
      h('span', {}, 'Share')
    );

    const muteBtn = h(
      'button',
      {
        type: 'button',
        className: 'reel-rail-btn',
        onClick: () => {
          isMuted = !isMuted;
          setFeedSoundEnabled(!isMuted);
          for (const item of reelItems) {
            if (item.isYouTube && item.iframeEl && item.iframeEl.contentWindow) {
              item.iframeEl.contentWindow.postMessage(
                JSON.stringify({ event: 'command', func: isMuted ? 'mute' : 'unMute', args: '' }),
                '*'
              );
              continue;
            }
            if (!item.videoEl) continue;
            if (item.trackAudio) {
              item.videoEl.muted = true;
              if (!isMuted && !item.videoEl.paused && item.videoEl.isConnected) {
                claimAudioFocus(item.trackAudio);
                item.trackAudio.play().catch(() => {});
              } else {
                item.trackAudio.pause();
              }
            } else {
              item.videoEl.muted = isMuted;
            }
          }
          document.querySelectorAll('.reel-mute-icon').forEach((el) => {
            el.innerHTML = '';
            el.appendChild(isMuted ? icons.volumeOff(22) : icons.volumeOn(22));
          });
          document.querySelectorAll('.reel-audio-pill .music-eq').forEach((eq) => {
            eq.classList.toggle('playing', !isMuted);
          });
        },
      },
      h('span', { className: 'reel-mute-icon' }, isMuted ? icons.volumeOff(22) : icons.volumeOn(22))
    );

    const isSelf = !isGlobal && store.user && store.user.id === post.user_id;
    const followBtn =
      !isGlobal && !isSelf && !post.author.is_following
        ? h(
            'button',
            {
              type: 'button',
              className: 'reel-follow-btn',
              onClick: async () => {
                try {
                  const res = await api.post(`/api/users/${encodeURIComponent(post.author.username)}/follow`);
                  post.author.is_following = res.is_following;
                  followBtn.textContent = 'Following';
                  followBtn.disabled = true;
                } catch (err) {
                  showToast(err.message, true);
                }
              },
            },
            'Follow'
          )
        : null;

    const speeds = [1, 1.5, 2, 0.5];
    let speedIdx = 0;
    const speedBtn = h(
      'button',
      {
        type: 'button',
        className: 'reel-rail-btn',
        title: 'Playback speed',
        onClick: () => {
          speedIdx = (speedIdx + 1) % speeds.length;
          const spd = speeds[speedIdx];
          videoEl.playbackRate = spd;
          if (trackAudio) trackAudio.playbackRate = spd;
          speedBtn.textContent = `${spd}x`;
        },
      },
      '1x'
    );

    const autoNextBtn = h(
      'button',
      {
        type: 'button',
        className: 'reel-rail-btn',
        title: 'Auto scroll next reel',
        onClick: () => {
          autoNext = !autoNext;
          for (const item of reelItems) {
            item.videoEl.loop = !autoNext;
          }
          document.querySelectorAll('.reel-autonext-lbl').forEach((el) => {
            el.textContent = autoNext ? 'Auto' : 'Loop';
          });
          showToast(autoNext ? 'Auto-Next Reel ON' : 'Repeat Loop ON');
        },
      },
      h('span', { className: 'reel-autonext-lbl' }, autoNext ? 'Auto' : 'Loop')
    );

    const fitBtn = h(
      'button',
      {
        type: 'button',
        className: 'reel-rail-btn',
        title: 'Fit / Fill screen',
        onClick: () => {
          fitContain = !fitContain;
          videoEl.classList.toggle('fit-contain', fitContain);
        },
      },
      '⤢'
    );

    const nextBtn = h(
      'button',
      {
        type: 'button',
        className: 'reel-rail-btn',
        title: 'Next Reel',
        onClick: () => {
          if (slide.nextElementSibling) {
            slide.nextElementSibling.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        },
      },
      '↓ Next'
    );

    const sourceTag = isGlobal
      ? h('span', { className: 'reel-source-badge' }, post.location || 'Global Reel')
      : null;

    const slide = h(
      'section',
      { className: 'reel-slide' },
      ambientImg,
      isYouTube ? iframeWrap : videoEl,
      h('div', { className: 'reel-scrim' }),
      playIndicator,
      errorHint,
      heartBurst,
      h(
        'div',
        { className: 'reel-overlay-bottom' },
        h(
          'div',
          { className: 'reel-author-row' },
          h(
            'button',
            {
              type: 'button',
              style: { display: 'flex', alignItems: 'center', gap: '8px', color: '#fff', fontWeight: 700 },
              onClick: () => {
                if (!isGlobal) {
                  openProfile(post.author.username);
                  return;
                }
                if (post.external_url && post.external_url.startsWith('https://')) {
                  window.open(post.external_url, '_blank', 'noopener,noreferrer');
                }
              },
            },
            renderAvatar(post.author?.avatar_url, 34),
            post.author?.username || 'creator',
            post.author?.is_verified ? renderVerifiedBadge() : null
          ),
          followBtn,
          sourceTag
        ),
        post.caption ? h('div', { style: { fontSize: '14px' } }, post.caption) : null,
        h(
          'button',
          {
            type: 'button',
            className: 'reel-audio-pill',
            onClick: () => {
              if (isGlobal || !post.music?.url) return;
              videoEl.pause();
              if (trackAudio) trackAudio.pause();
              openAudioPageModal(post.music);
            },
          },
          post.music?.url ? renderMusicCover(post.music.cover, 20) : icons.music(13),
          renderEqualizerBars(!isMuted),
          h(
            'span',
            { style: { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } },
            post.music?.url
              ? `${post.music.title} • ${post.music.artist}`
              : `Original audio • @${post.author?.username || 'creator'}`
          )
        )
      ),
      h(
        'div',
        { className: 'reel-actions-rail' },
        likeBtn,
        commentBtn,
        shareBtn,
        saveBtn,
        !isYouTube ? speedBtn : null,
        !isYouTube ? autoNextBtn : null,
        !isYouTube ? fitBtn : null,
        isYouTube ? nextBtn : null,
        muteBtn
      ),
      progressBar
    );

    if (!isYouTube) {
      videoEl.addEventListener('ended', () => {
        if (autoNext && slide.nextElementSibling) {
          slide.nextElementSibling.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    }

    if (trackAudio) {
      trackAudio.addEventListener('timeupdate', () => {
        if (!slide.isConnected && !trackAudio.paused) trackAudio.pause();
      });
    }
    if (observer) observer.observe(observeEl);
    return slide;
  }

  function appendReels(list) {
    for (const post of list) {
      const idKey = String(post.id);
      if (renderedIds.has(idKey)) continue;
      renderedIds.add(idKey);
      container.appendChild(buildReelSlide(post));
    }
  }

  async function loadPage(page = 1, { append = false, startId = 0, preload = null } = {}) {
    if (loading) return;
    loading = true;
    const seq = loadSeq;
    if (!append) {
      container.innerHTML = '';
      if (!preload?.length) {
        container.appendChild(h('div', { className: 'empty-state', style: { color: '#fff' } }, 'Loading Reels...'));
      }
    }

    try {
      let orderedPreload = [];
      if (!append && preload?.length) {
        const sIdx = preload.findIndex((p) => Number(p.id) === Number(startId));
        if (sIdx > 0) {
          orderedPreload = [preload[sIdx], ...preload.slice(0, sIdx), ...preload.slice(sIdx + 1)];
        } else {
          orderedPreload = [...preload];
        }
        container.innerHTML = '';
        appendReels(orderedPreload);
      }

      const qs = new URLSearchParams({
        category: activeCategory,
        page: String(page),
      });
      if (activeQuery) qs.set('q', activeQuery);
      if (startId && !append) qs.set('startId', String(startId));

      const data = await api.get(`/api/reels/feed?${qs.toString()}`);
      if (seq !== loadSeq) return;

      const fetched = data.reels || [];
      hasMore = Boolean(data.hasMore);
      currentPage = page;

      if (!append && !orderedPreload.length) {
        container.innerHTML = '';
      }

      if (!fetched.length && !renderedIds.size) {
        container.appendChild(
          h(
            'div',
            { className: 'empty-state', style: { color: '#fff' } },
            icons.reels(false, 42),
            h('h3', { style: { color: '#fff' } }, activeCategory === 'following' ? 'No Followed Reels Yet' : 'No Reels found'),
            h('p', {}, 'Follow creators or switch to For You / World Trending!'),
            h(
              'button',
              {
                type: 'button',
                className: 'btn btn-primary',
                onClick: () => {
                  activeCategory = 'for_you';
                  activeQuery = '';
                  renderChips();
                  resetAndLoad();
                },
              },
              'Open Global For You Reels'
            )
          )
        );
        return;
      }

      appendReels(fetched);
    } catch (err) {
      if (!append && !renderedIds.size) {
        container.innerHTML = '';
        container.appendChild(h('div', { className: 'empty-state', style: { color: '#fff' } }, err.message));
      }
    } finally {
      loading = false;
    }
  }

  function resetAndLoad() {
    loadSeq += 1;
    pauseAllReels();
    reelItems.length = 0;
    renderedIds.clear();
    currentPage = 1;
    hasMore = true;
    loadPage(1, { append: false });
  }

  loadPage(1, {
    append: false,
    startId: initialStartId,
    preload: initialCustomList,
  });

  stage._cleanup = () => {
    pauseAllReels();
    if (observer) observer.disconnect();
  };

  return stage;
}
