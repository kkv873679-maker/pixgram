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

export function renderReelsView() {
  let isMuted = !isFeedSoundEnabled();
  const container = h('div', { className: 'reels-container' });
  container.appendChild(
    h('div', { className: 'empty-state', style: { color: '#fff' } }, 'Loading Reels...')
  );

  async function loadReels() {
    try {
      const data = await api.get('/api/posts?mode=reels&limit=30');
      container.innerHTML = '';
      if (!data.posts.length) {
        container.appendChild(
          h(
            'div',
            { className: 'empty-state', style: { color: '#fff' } },
            icons.reels(false, 42),
            h('h3', { style: { color: '#fff' } }, 'No Reels yet'),
            h('p', {}, 'Upload a short video to start the Reels feed!'),
            h(
              'button',
              { type: 'button', className: 'btn btn-primary', onClick: () => navigate('/create') },
              'Upload Reel'
            )
          )
        );
        return;
      }

      const reelItems = [];
      const observer =
        'IntersectionObserver' in window
          ? new IntersectionObserver(
              (entries) => {
                for (const entry of entries) {
                  const vid = entry.target;
                  const entryItem = reelItems.find((r) => r.videoEl === vid);
                  const trackAudio = entryItem?.trackAudio || null;
                  if (entry.isIntersecting) {
                    if (!entryItem.viewed) {
                      entryItem.viewed = true;
                      api.post(`/api/posts/${entryItem.postId}/view`).catch(() => {});
                    }
                    vid.muted = trackAudio ? true : isMuted;
                    vid.play().catch(() => {});
                    if (trackAudio) {
                      if (!isMuted) {
                        claimAudioFocus(trackAudio);
                        trackAudio.play().catch(() => {});
                      } else {
                        trackAudio.pause();
                      }
                    }
                  } else {
                    vid.pause();
                    if (trackAudio) trackAudio.pause();
                  }
                }
              },
              { root: container, threshold: 0.7 }
            )
          : null;

      for (const post of data.posts) {
        const trackAudio = post.music?.url ? setupTrackAudio(post.music.url, post.music.start) : null;
        const videoEl = h('video', {
          src: resolveUrl(post.media_url),
          className: 'reel-video',
          loop: true,
          muted: trackAudio ? true : isMuted,
          playsInline: true,
          preload: 'metadata',
        });
        const reelEntry = { videoEl, trackAudio, visible: false, postId: post.id, viewed: false };
        reelItems.push(reelEntry);

        const progressFill = h('div', { className: 'reel-progress-fill' });
        const progressBar = h('div', { className: 'reel-progress-bar' }, progressFill);
        videoEl.addEventListener('timeupdate', () => {
          if (videoEl.duration && Number.isFinite(videoEl.duration)) {
            progressFill.style.width = `${(videoEl.currentTime / videoEl.duration) * 100}%`;
          }
        });

        const playIndicator = h(
          'div',
          { className: 'reel-play-indicator', style: { display: 'none' } },
          icons.play(28)
        );
        const heartBurst = h('div', { className: 'heart-burst' }, icons.heart(true, 86));

        const likeCountSpan = h('span', {}, formatCount(post.likes_count));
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
        videoEl.addEventListener('click', () => {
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

        const commentCountSpan = h('span', {}, formatCount(post.comments_count));
        const commentBtn = h(
          'button',
          {
            type: 'button',
            className: 'reel-rail-btn',
            onClick: () =>
              openCommentsModal(post, {
                onCountChange: (count) => {
                  post.comments_count = count;
                  commentCountSpan.textContent = formatCount(count);
                },
              }),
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

        const muteBtn = h(
          'button',
          {
            type: 'button',
            className: 'reel-rail-btn',
            onClick: () => {
              isMuted = !isMuted;
              setFeedSoundEnabled(!isMuted);
              for (const item of reelItems) {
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

        const isSelf = store.user && store.user.id === post.user_id;
        const followBtn =
          !isSelf && !post.author.is_following
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'reel-follow-btn',
                  onClick: async () => {
                    try {
                      const res = await api.post(
                        `/api/users/${encodeURIComponent(post.author.username)}/follow`
                      );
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

        const slide = h(
          'section',
          { className: 'reel-slide' },
          videoEl,
          h('div', { className: 'reel-scrim' }),
          playIndicator,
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
                  onClick: () => openProfile(post.author.username),
                },
                renderAvatar(post.author.avatar_url, 34),
                post.author.username,
                post.author.is_verified ? renderVerifiedBadge() : null
              ),
              followBtn
            ),
            post.caption ? h('div', { style: { fontSize: '14px' } }, post.caption) : null,
            h(
              'button',
              {
                type: 'button',
                className: 'reel-audio-pill',
                onClick: () => {
                  if (!post.music?.url) return;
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
                  : `Original audio • @${post.author.username}`
              )
            )
          ),
          h(
            'div',
            { className: 'reel-actions-rail' },
            likeBtn,
            commentBtn,
            h(
              'button',
              {
                type: 'button',
                className: 'reel-rail-btn',
                onClick: () => openSharePostModal(post),
              },
              icons.send(25),
              h('span', {}, 'Share')
            ),
            saveBtn,
            speedBtn,
            muteBtn
          ),
          progressBar
        );

        container.appendChild(slide);
        if (trackAudio) {
          trackAudio.addEventListener('timeupdate', () => {
            if (!slide.isConnected && !trackAudio.paused) {
              trackAudio.pause();
            }
          });
        }
        if (observer) observer.observe(videoEl);
      }
    } catch (err) {
      container.innerHTML = '';
      container.appendChild(h('div', { className: 'empty-state', style: { color: '#fff' } }, err.message));
    }
  }

  loadReels();
  return container;
}
