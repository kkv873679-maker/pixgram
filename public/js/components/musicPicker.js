import { api } from '../api.js';
import { resolveUrl } from '../config.js';
import { icons } from '../icons.js';
import { h, showToast } from '../utils.js';

const MUSIC_CATEGORIES = [
  { id: 'for_you', label: 'For You', term: 'top hindi punjabi hits' },
  { id: 'hindi', label: 'Hindi', term: 'arijit singh hindi romantic' },
  { id: 'punjabi', label: 'Punjabi', term: 'sidhu moose wala shubh diljit' },
  { id: 'lofi', label: 'Lo-Fi', term: 'hindi lofi slowed reverb' },
  { id: 'phonk', label: 'Gym / Phonk', term: 'phonk workout gym' },
  { id: 'english', label: 'English', term: 'english pop hits weeknd' },
  { id: 'devotional', label: 'Bhajan', term: 'hanuman chalisa krishna bhajan' },
  { id: 'apk_pack', label: '🎛️ Studio Pack', apkOnly: true },
  { id: 'local', label: 'PixGram Beats' },
  { id: 'upload', label: '📁 Phone MP3' },
];

async function searchItunesFromPhone(term, limit = 30) {
  const clean = String(term || '').trim();
  if (!clean) return [];
  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(
      clean
    )}&media=music&entity=song&limit=${limit}&country=IN`;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 5000) : null;
    const res = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
    if (timer) clearTimeout(timer);
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data?.results) ? data.results : [];
    const out = [];
    for (const item of list) {
      if (!item.previewUrl || !item.previewUrl.startsWith('https://')) continue;
      out.push({
        id: `itunes_${item.trackId}`,
        title: String(item.trackName || 'Track').slice(0, 80),
        artist: String(item.artistName || 'Artist').slice(0, 60),
        genre: String(item.primaryGenreName || 'Music').slice(0, 32),
        cover: item.artworkUrl100 ? item.artworkUrl100.replace('/100x100bb.', '/300x300bb.') : '',
        duration: 30,
        url: item.previewUrl,
      });
    }
    return out;
  } catch {
    return [];
  }
}

const WAVEFORM_HEIGHTS = [
  28, 46, 72, 54, 88, 65, 38, 92, 76, 48, 82, 95,
  58, 40, 85, 68, 52, 90, 74, 44, 66, 86, 60, 42,
  78, 94, 56, 46, 84, 70, 50, 88, 62, 44, 68, 36,
];

let feedSoundEnabled = false;

export function isFeedSoundEnabled() {
  return feedSoundEnabled;
}

export function setFeedSoundEnabled(next) {
  feedSoundEnabled = Boolean(next);
  window.dispatchEvent(new CustomEvent('pixgram:feed-sound', { detail: feedSoundEnabled }));
}

export function subscribeFeedSound(listener) {
  const handler = (e) => listener(Boolean(e.detail));
  window.addEventListener('pixgram:feed-sound', handler);
  return () => window.removeEventListener('pixgram:feed-sound', handler);
}

export function formatMusicTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${rem < 10 ? '0' : ''}${rem}`;
}

export function resolveAudioPlaybackUrl(musicUrl) {
  if (!musicUrl) return '';
  if (musicUrl.includes('discoveryprovider.audius.co')) {
    return musicUrl;
  }
  if (musicUrl.startsWith('https://')) {
    return resolveUrl(`/api/music/stream?url=${encodeURIComponent(musicUrl)}`);
  }
  return resolveUrl(musicUrl);
}

export function appendMusicToFormData(fd, music) {
  if (!music) return;
  if (music.file) {
    fd.append('music', music.file);
    if (music.title) fd.append('music_title', music.title);
    if (music.artist) fd.append('music_artist', music.artist);
  } else if (music.url) {
    fd.append('music_url', music.url);
    if (music.title) fd.append('music_title', music.title);
    if (music.artist) fd.append('music_artist', music.artist);
    if (music.cover) fd.append('music_cover', music.cover);
  }
  if (music.start) {
    fd.append('music_start', String(Math.max(0, Math.round(Number(music.start) || 0))));
  }
}

export function claimAudioFocus(audioEl) {
  window.dispatchEvent(new CustomEvent('pixgram:audio-active', { detail: audioEl }));
}

export function bindAudioFocusListener(audioEl, onYield) {
  const handler = (e) => {
    if (e.detail !== audioEl && !audioEl.paused) {
      audioEl.pause();
      if (onYield) onYield();
    }
  };
  window.addEventListener('pixgram:audio-active', handler);
  return () => window.removeEventListener('pixgram:audio-active', handler);
}

export function setupTrackAudio(musicUrl, startSec = 0, clipSeconds = 0) {
  const resolved = resolveAudioPlaybackUrl(musicUrl);
  const audio = new Audio(resolved);
  audio.preload = 'metadata';
  let offset = Math.max(0, Number(startSec || 0));
  let appliedInitial = false;
  let fallbackTried = false;

  audio.addEventListener('error', () => {
    if (!fallbackTried && musicUrl && musicUrl.startsWith('https://') && resolved !== musicUrl) {
      fallbackTried = true;
      audio.src = musicUrl;
      audio.load();
    }
  });

  const seekToStart = () => {
    if (offset <= 0) {
      audio.currentTime = 0;
      return;
    }
    if (Number.isFinite(audio.duration) && audio.duration > offset + 0.5) {
      audio.currentTime = offset;
    } else if (!audio.duration) {
      audio.currentTime = offset;
    }
  };

  audio.addEventListener('loadedmetadata', () => {
    if (!appliedInitial && offset > 0) {
      appliedInitial = true;
      seekToStart();
    }
  });

  if (clipSeconds > 0) {
    audio.addEventListener('timeupdate', () => {
      const end = offset + clipSeconds;
      if (audio.currentTime >= end) {
        seekToStart();
      }
    });
  }

  audio.addEventListener('ended', () => {
    seekToStart();
    audio.play().catch(() => {});
  });

  audio.setClipStart = (nextStart) => {
    offset = Math.max(0, Number(nextStart || 0));
    appliedInitial = true;
    seekToStart();
  };

  return audio;
}

export function renderEqualizerBars(isPlaying = false) {
  return h(
    'span',
    { className: `music-eq${isPlaying ? ' playing' : ''}`, ariaHidden: 'true' },
    h('i'),
    h('i'),
    h('i')
  );
}

export function renderMusicCover(coverUrl, size = 28) {
  const style = { width: `${size}px`, height: `${size}px` };
  if (coverUrl) {
    return h('img', {
      src: coverUrl,
      alt: '',
      className: 'music-cover-img',
      style,
      loading: 'lazy',
      onError: (e) => {
        e.currentTarget.style.display = 'none';
      },
    });
  }
  return h(
    'span',
    { className: 'music-cover-fallback', style },
    icons.music(Math.max(11, Math.round(size * 0.48)))
  );
}

export function renderPreviewMusicSticker(music, { onEdit, onRemove } = {}) {
  if (!music) return null;
  let audio = null;
  let playing = false;

  if (music.file || music.url) {
    const src = music.file ? URL.createObjectURL(music.file) : resolveAudioPlaybackUrl(music.url);
    audio = new Audio(src);
    audio.preload = 'metadata';
    const offset = Math.max(0, Number(music.start || 0));
    audio.addEventListener('loadedmetadata', () => {
      if (offset > 0 && Number.isFinite(audio.duration) && audio.duration > offset) {
        audio.currentTime = offset;
      }
    });
    audio.addEventListener('ended', () => {
      audio.currentTime = offset;
      audio.play().catch(() => {});
    });
    audio.addEventListener('pause', () => {
      playing = false;
      syncState();
    });
    if (music.file) {
      audio.addEventListener('error', () => URL.revokeObjectURL(src), { once: true });
    }
  }

  const eqWrap = h('span', {}, renderEqualizerBars(false));
  const iconBtn = h(
    'button',
    {
      type: 'button',
      className: 'preview-sticker-ctrl',
      ariaLabel: 'Preview music',
      onClick: (e) => {
        e.stopPropagation();
        if (!audio) return;
        if (audio.paused) {
          claimAudioFocus(audio);
          audio
            .play()
            .then(() => {
              playing = true;
              syncState();
            })
            .catch(() => showToast('Tap again to play preview', true));
        } else {
          audio.pause();
          playing = false;
          syncState();
        }
      },
    },
    icons.play(12)
  );

  function syncState() {
    eqWrap.innerHTML = '';
    eqWrap.appendChild(renderEqualizerBars(playing));
    iconBtn.innerHTML = '';
    iconBtn.appendChild(playing ? h('span', { style: { fontSize: '9px', fontWeight: 700 } }, '❚❚') : icons.play(12));
  }

  const sticker = h(
    'div',
    {
      className: 'preview-music-sticker',
      onClick: (e) => {
        e.stopPropagation();
        if (audio) audio.pause();
        if (onEdit) onEdit();
      },
    },
    renderMusicCover(music.cover, 36),
    h(
      'div',
      { style: { minWidth: 0, flex: 1 } },
      h(
        'div',
        { className: 'preview-sticker-title' },
        music.title
      ),
      h(
        'div',
        { className: 'preview-sticker-artist' },
        `${music.artist}${music.start ? ` • ${formatMusicTime(music.start)}` : ''}`
      )
    ),
    eqWrap,
    iconBtn,
    onRemove
      ? h(
          'button',
          {
            type: 'button',
            className: 'preview-sticker-ctrl',
            ariaLabel: 'Remove song',
            onClick: (e) => {
              e.stopPropagation();
              if (audio) audio.pause();
              onRemove();
            },
          },
          icons.close(12)
        )
      : null
  );

  if (audio) {
    bindAudioFocusListener(audio, () => {
      playing = false;
      syncState();
    });
    audio.addEventListener('timeupdate', () => {
      if (!sticker.isConnected && !audio.paused) {
        audio.pause();
      }
    });
  }

  return sticker;
}

export function openMusicPicker({ current = null, onSelect } = {}) {
  let step = current?.url || current?.file ? 'trim' : 'browse';
  let activeCategory = current?.file ? 'upload' : 'for_you';
  let searchQuery = '';
  let tracks = [];
  let loading = true;
  let searchTimer = null;

  let picked = current ? { ...current } : null;
  let customFile = current?.file || null;
  let customObjectUrl = current?.file ? URL.createObjectURL(current.file) : null;
  let customTitle = current?.file ? current.title || '' : '';
  let customArtist = current?.file ? current.artist || 'Original Sound' : 'Original Sound';

  let previewAudio = null;
  let previewKey = null;
  let previewIsPlaying = false;
  let clipPlayheadIdx = 0;

  function stopPreview() {
    if (previewAudio) {
      previewAudio.pause();
      previewAudio = null;
    }
    previewKey = null;
    previewIsPlaying = false;
  }

  function closePicker() {
    if (searchTimer) clearTimeout(searchTimer);
    stopPreview();
    if (customObjectUrl) {
      URL.revokeObjectURL(customObjectUrl);
      customObjectUrl = null;
    }
    document.removeEventListener('keydown', onKeyDown);
    backdrop.remove();
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') closePicker();
  }
  document.addEventListener('keydown', onKeyDown);

  function startAudioPreview(track, startAt = 0, clipLoop = false) {
    const srcKey = track.file ? `file:${track.file.name}` : track.url;
    if (previewKey === srcKey && previewAudio) {
      if (previewAudio.paused) {
        claimAudioFocus(previewAudio);
        previewAudio.setClipStart(startAt);
        previewAudio.play().catch(() => {});
      } else {
        previewAudio.setClipStart(startAt);
      }
      return;
    }

    stopPreview();
    const audio = track.file
      ? (() => {
          const a = new Audio(customObjectUrl);
          a.preload = 'metadata';
          let applied = false;
          a.setClipStart = (s) => {
            if (Number.isFinite(a.duration) && a.duration > s) a.currentTime = s;
          };
          a.addEventListener('loadedmetadata', () => {
            if (!applied && Number.isFinite(a.duration)) {
              applied = true;
              const maxS = Math.max(0, Math.floor(a.duration - 5));
              if (picked && maxS > 15 && maxS <= 120) {
                picked._maxStart = maxS;
                if (step === 'trim') renderFooter();
              }
              if (startAt > 0 && a.duration > startAt) a.currentTime = startAt;
            }
          });
          a.addEventListener('ended', () => {
            a.setClipStart(picked?.start || 0);
            a.play().catch(() => {});
          });
          return a;
        })()
      : setupTrackAudio(track.url, startAt, clipLoop ? 15 : 0);

    previewAudio = audio;
    previewKey = srcKey;

    audio.addEventListener('play', () => {
      previewIsPlaying = true;
      updatePlayingIndicators();
    });
    audio.addEventListener('pause', () => {
      if (previewAudio === audio) {
        previewIsPlaying = false;
        updatePlayingIndicators();
      }
    });
    audio.addEventListener('timeupdate', () => {
      if (previewAudio === audio && step === 'trim' && Number.isFinite(audio.duration) && audio.duration > 0) {
        const ratio = Math.min(0.999, Math.max(0, audio.currentTime / audio.duration));
        clipPlayheadIdx = Math.floor(ratio * WAVEFORM_HEIGHTS.length);
        updatePlayheadBar();
      }
    });

    claimAudioFocus(audio);
    audio.play().catch(() => showToast('Tap Play to preview audio', true));
  }

  function updatePlayingIndicators() {
    if (step === 'browse') {
      renderBrowseList();
    } else {
      renderTrimPlayBtn();
    }
  }

  let trimWaveBars = [];
  function updatePlayheadBar() {
    trimWaveBars.forEach((bar, i) => {
      bar.classList.toggle('now', previewIsPlaying && i === clipPlayheadIdx);
    });
  }

  const headerTitle = h('span', { style: { fontWeight: 700, fontSize: '15.5px' } }, 'Music');
  const headerLeftBtn = h('button', { type: 'button', className: 'icon-btn' }, icons.music(19));
  const bodyWrap = h('div', { className: 'modal-body' });
  const footerWrap = h('div', { className: 'modal-footer' });

  const panel = h(
    'div',
    {
      className: 'modal-panel',
      onClick: (e) => e.stopPropagation(),
    },
    h(
      'div',
      { className: 'modal-header' },
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
        headerLeftBtn,
        headerTitle
      ),
      h(
        'button',
        { type: 'button', className: 'icon-btn', onClick: closePicker, ariaLabel: 'Close music picker' },
        icons.close(20)
      )
    ),
    bodyWrap,
    footerWrap
  );

  const backdrop = h(
    'div',
    { className: 'modal-backdrop', style: { zIndex: 140 }, onClick: closePicker },
    panel
  );

  const customFileInput = h('input', {
    type: 'file',
    accept: 'audio/*,.mp3,.m4a,.ogg,.wav,.aac',
    style: { display: 'none' },
    onChange: () => {
      const f = customFileInput.files?.[0];
      if (!f) return;
      if (f.size > 15 * 1024 * 1024) {
        showToast('Audio file must be under 15 MB', true);
        customFileInput.value = '';
        return;
      }
      stopPreview();
      if (customObjectUrl) URL.revokeObjectURL(customObjectUrl);
      customFile = f;
      customObjectUrl = URL.createObjectURL(f);
      const cleanName = f.name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').trim();
      customTitle = cleanName.slice(0, 80) || 'Custom Song';
      picked = {
        file: customFile,
        title: customTitle,
        artist: customArtist || 'Original Sound',
        cover: '',
        url: null,
        duration: 60,
        start: 0,
      };
      customFileInput.value = '';
      step = 'trim';
      renderModal();
      startAudioPreview(picked, 0, true);
    },
  });

  async function fetchSongs() {
    if (activeCategory === 'upload') return;
    loading = true;
    renderBrowseList();
    try {
      if (activeCategory === 'apk_pack' && window.PixGramNative) {
        const res = await fetch('/apk-assets/packs.json');
        const j = res.ok ? await res.json() : null;
        const all = [...(j?.music || []), ...(j?.sfx || []).map((s) => ({ ...s, artist: 'PixGram SFX', genre: 'SFX', duration: 2 }))];
        const qLower = searchQuery.trim().toLowerCase();
        tracks = qLower ? all.filter((t) => t.title?.toLowerCase().includes(qLower) || t.name?.toLowerCase().includes(qLower)) : all;
        tracks = tracks.map((t) => ({ ...t, title: t.title || t.name || 'Studio Sound' }));
      } else {
        const qTrim = searchQuery.trim();
        const catObj = MUSIC_CATEGORIES.find((c) => c.id === activeCategory);
        const directTerm = qTrim || catObj?.term || '';

        const qs = new URLSearchParams();
        if (qTrim) qs.set('q', qTrim);
        if (activeCategory && activeCategory !== 'upload') qs.set('cat', activeCategory);

        const [directRes, serverRes] = await Promise.allSettled([
          activeCategory !== 'local' && directTerm ? searchItunesFromPhone(directTerm, 30) : Promise.resolve([]),
          api.get(`/api/music?${qs.toString()}`),
        ]);

        const phoneTracks = directRes.status === 'fulfilled' && Array.isArray(directRes.value) ? directRes.value : [];
        const srvTracks =
          serverRes.status === 'fulfilled' && Array.isArray(serverRes.value?.tracks) ? serverRes.value.tracks : [];

        const seen = new Set();
        const merged = [];
        for (const t of [...phoneTracks, ...srvTracks]) {
          const key = `${t.title}::${t.artist}`.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push(t);
        }
        tracks = merged;
      }
    } catch (err) {
      showToast(err.message || 'Could not load songs', true);
      tracks = [];
    } finally {
      loading = false;
      renderBrowseList();
    }
  }

  let listContainer = null;

  function renderBrowseList() {
    if (!listContainer) return;
    listContainer.innerHTML = '';

    if (activeCategory === 'upload') {
      listContainer.appendChild(
        h(
          'div',
          { style: { paddingTop: '6px' } },
          h(
            'button',
            {
              type: 'button',
              className: 'dropzone',
              style: { width: '100%', padding: '24px 16px' },
              onClick: () => customFileInput.click(),
            },
            icons.music(34),
            h('strong', {}, customFile ? `Picked: ${customFile.name}` : 'Select Song from Phone Storage'),
            h('span', { className: 'user-row-sub' }, 'MP3, M4A, WAV, AAC, OGG • Trim exact clip in next step')
          ),
          picked?.file
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-primary btn-full',
                  style: { marginTop: '12px' },
                  onClick: () => {
                    step = 'trim';
                    renderModal();
                    startAudioPreview(picked, picked.start || 0, true);
                  },
                },
                `Trim "${picked.title}" →`
              )
            : null
        )
      );
      return;
    }

    if (loading) {
      listContainer.appendChild(
        h('div', { className: 'empty-state', style: { padding: '28px 12px' } }, 'Searching songs...')
      );
      return;
    }

    if (!tracks.length) {
      listContainer.appendChild(
        h(
          'div',
          { className: 'empty-state', style: { padding: '26px 12px' } },
          h('p', {}, 'No matching songs found. Try another song name or upload MP3 from phone!')
        )
      );
      return;
    }

    for (const track of tracks) {
      const isPreviewPlaying = previewIsPlaying && previewKey === track.url;
      const isCurrent = picked && !picked.file && picked.url === track.url;

      const row = h(
        'div',
        {
          className: `music-track-row${isCurrent ? ' selected' : ''}`,
          onClick: () => {
            picked = {
              url: track.url,
              title: track.title,
              artist: track.artist,
              cover: track.cover || '',
              duration: Number(track.duration || 30),
              start: isCurrent ? Number(picked.start || 0) : 0,
            };
            step = 'trim';
            renderModal();
            startAudioPreview(picked, picked.start, true);
          },
        },
        h(
          'div',
          {
            className: 'music-thumb-wrap',
            onClick: (e) => {
              e.stopPropagation();
              if (isPreviewPlaying) {
                stopPreview();
                renderBrowseList();
              } else {
                startAudioPreview(track, 0, false);
              }
            },
          },
          renderMusicCover(track.cover, 48),
          h(
            'span',
            { className: `music-thumb-overlay${isPreviewPlaying ? ' playing' : ''}` },
            isPreviewPlaying ? renderEqualizerBars(true) : icons.play(15)
          )
        ),
        h(
          'div',
          { style: { flex: 1, minWidth: 0 } },
          h(
            'div',
            {
              style: {
                fontWeight: 700,
                fontSize: '14px',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              },
            },
            track.title
          ),
          h(
            'div',
            {
              className: 'user-row-sub',
              style: {
                fontSize: '12px',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              },
            },
            `${track.artist} • ${formatMusicTime(track.duration || 30)}`
          )
        ),
        h('span', { className: 'badge-pill' }, isCurrent ? 'Edit Clip' : 'Select')
      );
      listContainer.appendChild(row);
    }
  }

  let trimPlayBtn = null;
  function renderTrimPlayBtn() {
    if (!trimPlayBtn) return;
    trimPlayBtn.innerHTML = '';
    trimPlayBtn.appendChild(
      previewIsPlaying
        ? h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, renderEqualizerBars(true), 'Pause')
        : h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, icons.play(14), 'Play Clip')
    );
  }

  function renderModal() {
    bodyWrap.innerHTML = '';
    footerWrap.innerHTML = '';
    bodyWrap.appendChild(customFileInput);

    if (step === 'browse') {
      headerLeftBtn.innerHTML = '';
      headerLeftBtn.appendChild(icons.music(19));
      headerLeftBtn.onclick = null;
      headerTitle.textContent = 'Add Music';

      const searchInput = h('input', {
        type: 'search',
        className: 'input',
        placeholder: 'Search Hindi, Punjabi, English songs or singer...',
        value: searchQuery,
        style: { marginBottom: '10px' },
        onInput: (e) => {
          searchQuery = e.target.value;
          if (activeCategory === 'upload') activeCategory = 'for_you';
          if (searchTimer) clearTimeout(searchTimer);
          searchTimer = setTimeout(fetchSongs, 320);
        },
      });

      const catStrip = h('div', { className: 'chip-row', style: { paddingBottom: '10px' } });
      for (const cat of MUSIC_CATEGORIES) {
        if (cat.apkOnly && !window.PixGramNative) continue;
        catStrip.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: `pill-tab${activeCategory === cat.id ? ' active' : ''}`,
              style: { whiteSpace: 'nowrap', flexShrink: 0 },
              onClick: () => {
                activeCategory = cat.id;
                renderModal();
                if (cat.id !== 'upload') fetchSongs();
              },
            },
            cat.label
          )
        );
      }

      listContainer = h('div', { className: 'music-list' });
      bodyWrap.append(searchInput, catStrip, listContainer);
      renderBrowseList();

      if (current) {
        footerWrap.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-full',
              onClick: () => {
                if (onSelect) onSelect(null);
                closePicker();
              },
            },
            'Remove Current Song'
          )
        );
      }
      return;
    }

    // Step 2: Instagram Clip Trimmer
    headerLeftBtn.innerHTML = '';
    headerLeftBtn.appendChild(icons.back(21));
    headerLeftBtn.onclick = () => {
      stopPreview();
      step = 'browse';
      renderModal();
      if (!tracks.length) fetchSongs();
    };
    headerTitle.textContent = 'Trim Audio Clip';

    const dur = Math.max(16, Number(picked?.duration || 30));
    const maxStart = picked?._maxStart || Math.max(10, Math.min(60, dur - 10));
    const clipLen = Math.min(15, dur);
    if (picked.start > maxStart) picked.start = maxStart;

    trimPlayBtn = h('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      onClick: () => {
        if (previewIsPlaying) {
          stopPreview();
        } else {
          startAudioPreview(picked, picked.start || 0, true);
        }
      },
    });
    renderTrimPlayBtn();

    const startReadout = h(
      'div',
      { style: { fontWeight: 700, fontSize: '13px', textAlign: 'center', marginBottom: '6px' } },
      `Clip: ${formatMusicTime(picked.start)} → ${formatMusicTime(picked.start + clipLen)}`
    );

    const waveContainer = h('div', { className: 'music-waveform-box' });
    trimWaveBars = [];

    function paintWaveWindow() {
      const startFrac = dur > 0 ? picked.start / dur : 0;
      const endFrac = dur > 0 ? Math.min(1, (picked.start + clipLen) / dur) : 0.5;
      const startIdx = Math.floor(startFrac * WAVEFORM_HEIGHTS.length);
      const endIdx = Math.max(startIdx + 4, Math.ceil(endFrac * WAVEFORM_HEIGHTS.length));
      trimWaveBars.forEach((bar, i) => {
        bar.classList.toggle('in-window', i >= startIdx && i <= endIdx);
      });
    }

    for (let i = 0; i < WAVEFORM_HEIGHTS.length; i += 1) {
      const bar = h('span', {
        className: 'music-wave-bar',
        style: { height: `${WAVEFORM_HEIGHTS[i]}%` },
      });
      trimWaveBars.push(bar);
      waveContainer.appendChild(bar);
    }
    paintWaveWindow();

    const rangeSlider = h('input', {
      type: 'range',
      min: 0,
      max: maxStart,
      step: 1,
      value: Number(picked.start || 0),
      className: 'music-trim-range',
      onInput: (e) => {
        picked.start = Number(e.target.value || 0);
        startReadout.textContent = `Clip: ${formatMusicTime(picked.start)} → ${formatMusicTime(picked.start + clipLen)}`;
        paintWaveWindow();
        if (previewAudio && typeof previewAudio.setClipStart === 'function') {
          previewAudio.setClipStart(picked.start);
          if (previewAudio.paused) previewAudio.play().catch(() => {});
        }
      },
    });

    const editNameFields = picked.file
      ? h(
          'div',
          { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginTop: '12px' } },
          h('input', {
            type: 'text',
            className: 'input',
            placeholder: 'Song title',
            value: picked.title || customTitle,
            maxLength: 80,
            onInput: (e) => {
              picked.title = e.target.value;
            },
          }),
          h('input', {
            type: 'text',
            className: 'input',
            placeholder: 'Artist',
            value: picked.artist || customArtist,
            maxLength: 60,
            onInput: (e) => {
              picked.artist = e.target.value;
            },
          })
        )
      : null;

    bodyWrap.append(
      h(
        'div',
        { className: 'music-trim-hero' },
        renderMusicCover(picked.cover, 76),
        h(
          'div',
          { style: { minWidth: 0, flex: 1 } },
          h('div', { style: { fontWeight: 700, fontSize: '16px' } }, picked.title),
          h('div', { className: 'user-row-sub', style: { marginBottom: '8px' } }, picked.artist),
          h(
            'div',
            { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
            trimPlayBtn,
            h(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-sm',
                onClick: () => {
                  stopPreview();
                  step = 'browse';
                  renderModal();
                  if (!tracks.length) fetchSongs();
                },
              },
              'Change Song'
            )
          )
        )
      ),
      startReadout,
      waveContainer,
      rangeSlider,
      h(
        'div',
        { style: { display: 'flex', justifyContent: 'space-between', fontSize: '11.5px', color: 'var(--text-secondary)', marginTop: '4px' } },
        h('span', {}, 'Slide to pick favourite line (chorus)'),
        h('span', {}, `${clipLen}s clip`)
      ),
      editNameFields
    );

    footerWrap.appendChild(
      h(
        'div',
        { style: { display: 'flex', gap: '8px', width: '100%' } },
        current
          ? h(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary',
                onClick: () => {
                  if (onSelect) onSelect(null);
                  closePicker();
                },
              },
              'Remove'
            )
          : null,
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary',
            style: { flex: 1 },
            onClick: async (e) => {
              const btn = e.currentTarget;
              if (picked.url && picked.url.startsWith('/apk-assets/')) {
                btn.disabled = true;
                btn.textContent = 'Preparing Studio Track...';
                try {
                  const res = await fetch(picked.url);
                  const blob = await res.blob();
                  const fname = picked.url.split('/').pop() || 'studio.wav';
                  picked.file = new File([blob], fname, { type: 'audio/wav' });
                  picked.url = null;
                } catch (err) {
                  showToast(err.message || 'Could not read studio asset', true);
                  btn.disabled = false;
                  btn.textContent = 'Done ✓';
                  return;
                }
              }
              if (picked.file) {
                picked.title = String(picked.title || 'Custom Song').trim() || 'Custom Song';
                picked.artist = String(picked.artist || 'Original Sound').trim() || 'Original Sound';
              }
              if (onSelect) onSelect({ ...picked });
              closePicker();
            },
          },
          'Done ✓'
        )
      )
    );
  }

  document.body.appendChild(backdrop);
  renderModal();
  if (step === 'browse') {
    fetchSongs();
  }
}

export function createMusicPickerField({ value = null, onChange } = {}) {
  let selected = value;
  const wrap = h('div', { className: 'field-group' });

  function render() {
    wrap.innerHTML = '';
    if (selected) {
      wrap.appendChild(
        h(
          'div',
          { className: 'music-selected-bar' },
          renderMusicCover(selected.cover, 36),
          h(
            'div',
            { style: { minWidth: 0, flex: 1 } },
            h(
              'div',
              { style: { fontWeight: 700, fontSize: '13.5px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } },
              selected.title
            ),
            h(
              'div',
              { className: 'user-row-sub', style: { fontSize: '11.5px' } },
              `${selected.artist}${selected.start ? ` • starts @ ${formatMusicTime(selected.start)}` : ''}`
            )
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              onClick: () =>
                openMusicPicker({
                  current: selected,
                  onSelect: (next) => {
                    selected = next;
                    if (onChange) onChange(selected);
                    render();
                  },
                }),
            },
            'Edit'
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'icon-btn',
              ariaLabel: 'Remove song',
              onClick: () => {
                selected = null;
                if (onChange) onChange(null);
                render();
              },
            },
            icons.close(16)
          )
        )
      );
    } else {
      wrap.appendChild(
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-full',
            style: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' },
            onClick: () =>
              openMusicPicker({
                current: null,
                onSelect: (next) => {
                  selected = next;
                  if (onChange) onChange(selected);
                  render();
                },
              }),
          },
          icons.music(16),
          'Add Music (Search Songs / Phone MP3)'
        )
      );
    }
  }

  render();
  return {
    el: wrap,
    setValue(next) {
      selected = next;
      render();
    },
  };
}
