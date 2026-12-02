import { api } from '../api.js';
import { resolveUrl } from '../config.js';
import { icons } from '../icons.js';
import { h, showToast } from '../utils.js';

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

export function setupTrackAudio(musicUrl, startSec = 0) {
  const audio = new Audio(resolveUrl(musicUrl));
  audio.preload = 'metadata';
  const offset = Math.max(0, Number(startSec || 0));
  let initialApplied = false;

  const seekToStart = () => {
    if (offset > 0 && Number.isFinite(audio.duration) && audio.duration > offset) {
      audio.currentTime = offset;
    } else if (offset > 0 && !audio.duration) {
      audio.currentTime = offset;
    }
  };

  audio.addEventListener('loadedmetadata', () => {
    if (!initialApplied && offset > 0) {
      initialApplied = true;
      seekToStart();
    }
  });

  audio.addEventListener('ended', () => {
    seekToStart();
    audio.play().catch(() => {});
  });

  return audio;
}

export function openMusicPicker({ current = null, onSelect } = {}) {
  let activeTab = current?.file ? 'upload' : 'library';
  let catalog = [];
  let searchQuery = '';
  let loading = true;
  let picked = current ? { ...current } : null;
  let customFile = current?.file || null;
  let customTitle = current?.file ? current.title || '' : '';
  let customArtist = current?.file ? current.artist || 'Original Sound' : 'Original Sound';
  let customPreviewUrl = current?.file ? URL.createObjectURL(current.file) : null;
  let previewAudio = null;
  let previewUrlKey = null;

  function stopPreview() {
    if (previewAudio) {
      previewAudio.pause();
      previewAudio = null;
    }
    previewUrlKey = null;
  }

  function closePicker() {
    stopPreview();
    if (customPreviewUrl) {
      URL.revokeObjectURL(customPreviewUrl);
      customPreviewUrl = null;
    }
    document.removeEventListener('keydown', onKeyDown);
    backdrop.remove();
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') closePicker();
  }
  document.addEventListener('keydown', onKeyDown);

  function togglePreview(url, startSec = 0) {
    if (previewUrlKey === url && previewAudio && !previewAudio.paused) {
      stopPreview();
      renderBody();
      return;
    }
    stopPreview();
    const audio = setupTrackAudio(url, startSec);
    previewAudio = audio;
    previewUrlKey = url;
    claimAudioFocus(audio);
    audio.addEventListener('pause', () => {
      if (previewAudio === audio) {
        previewUrlKey = null;
        renderBody();
      }
    });
    audio.play().catch(() => showToast('Tap again to play audio preview', true));
    renderBody();
  }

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
        'span',
        { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
        icons.music(18),
        'Add Music / Song'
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
      if (customPreviewUrl) URL.revokeObjectURL(customPreviewUrl);
      customFile = f;
      customPreviewUrl = URL.createObjectURL(f);
      const baseName = f.name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').trim();
      customTitle = baseName.slice(0, 80) || 'Custom Song';
      picked = {
        file: customFile,
        title: customTitle,
        artist: customArtist || 'Original Sound',
        url: null,
        start: 0,
      };
      customFileInput.value = '';
      renderBody();
      renderFooter();
    },
  });

  function renderBody() {
    bodyWrap.innerHTML = '';

    const tabs = h(
      'div',
      { style: { display: 'flex', gap: '8px', marginBottom: '12px' } },
      h(
        'button',
        {
          type: 'button',
          className: `pill-tab${activeTab === 'library' ? ' active' : ''}`,
          style: { flex: 1 },
          onClick: () => {
            activeTab = 'library';
            renderBody();
            renderFooter();
          },
        },
        '🎵 Built-in Songs'
      ),
      h(
        'button',
        {
          type: 'button',
          className: `pill-tab${activeTab === 'upload' ? ' active' : ''}`,
          style: { flex: 1 },
          onClick: () => {
            activeTab = 'upload';
            renderBody();
            renderFooter();
          },
        },
        '📁 Upload from Phone'
      )
    );
    bodyWrap.appendChild(tabs);
    bodyWrap.appendChild(customFileInput);

    if (activeTab === 'library') {
      const searchInput = h('input', {
        type: 'search',
        className: 'input',
        placeholder: 'Search songs, mood, Hindi/Desi, Lo-Fi...',
        value: searchQuery,
        style: { marginBottom: '12px' },
        onInput: (e) => {
          searchQuery = e.target.value;
          renderLibraryList(listWrap);
        },
      });
      const listWrap = h('div', { className: 'music-list' });
      bodyWrap.append(searchInput, listWrap);
      renderLibraryList(listWrap);
    } else {
      const titleInput = h('input', {
        type: 'text',
        className: 'input',
        placeholder: 'Song name (e.g. Kesariya)',
        value: customTitle,
        maxLength: 80,
        onInput: (e) => {
          customTitle = e.target.value;
          if (picked?.file) picked.title = customTitle.trim() || 'Custom Song';
        },
      });
      const artistInput = h('input', {
        type: 'text',
        className: 'input',
        placeholder: 'Artist / Singer (optional)',
        value: customArtist,
        maxLength: 60,
        onInput: (e) => {
          customArtist = e.target.value;
          if (picked?.file) picked.artist = customArtist.trim() || 'Original Sound';
        },
      });

      const pickBtn = h(
        'button',
        {
          type: 'button',
          className: 'dropzone',
          style: { width: '100%', padding: '20px 14px', marginBottom: '12px' },
          onClick: () => customFileInput.click(),
        },
        icons.music(28),
        h('strong', {}, customFile ? `Selected: ${customFile.name}` : 'Tap to pick MP3 / M4A / WAV from phone'),
        h('span', { className: 'user-row-sub' }, 'Any song or audio clip on your device (max 15 MB)')
      );

      bodyWrap.appendChild(pickBtn);
      if (customPreviewUrl) {
        bodyWrap.appendChild(
          h(
            'div',
            { style: { marginBottom: '12px' } },
            h('audio', {
              src: customPreviewUrl,
              controls: true,
              style: { width: '100%' },
            })
          )
        );
      }
      bodyWrap.append(
        h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Song Title'), titleInput),
        h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Artist'), artistInput)
      );
    }
  }

  function renderLibraryList(listWrap) {
    listWrap.innerHTML = '';
    if (loading) {
      listWrap.appendChild(h('p', { className: 'user-row-sub', style: { padding: '12px 0' } }, 'Loading songs...'));
      return;
    }

    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? catalog.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            t.artist.toLowerCase().includes(q) ||
            (t.genre || '').toLowerCase().includes(q)
        )
      : catalog;

    if (!filtered.length) {
      listWrap.appendChild(
        h('p', { className: 'user-row-sub', style: { padding: '12px 0' } }, 'No matching songs in library — try uploading an MP3 from your phone tab!')
      );
      return;
    }

    for (const track of filtered) {
      const isSelected = picked && !picked.file && picked.url === track.url;
      const isPlaying = previewUrlKey === track.url && previewAudio && !previewAudio.paused;

      const row = h(
        'div',
        {
          className: `music-track-row${isSelected ? ' selected' : ''}`,
          onClick: () => {
            picked = {
              url: track.url,
              title: track.title,
              artist: track.artist,
              start: isSelected ? picked.start || 0 : 0,
            };
            renderBody();
            renderFooter();
          },
        },
        h(
          'button',
          {
            type: 'button',
            className: `music-play-btn${isPlaying ? ' playing' : ''}`,
            ariaLabel: isPlaying ? 'Pause preview' : 'Play preview',
            onClick: (e) => {
              e.stopPropagation();
              togglePreview(track.url, isSelected ? picked.start || 0 : 0);
            },
          },
          isPlaying ? '❚❚' : icons.play(15)
        ),
        h(
          'div',
          { style: { flex: 1, minWidth: 0 } },
          h('div', { style: { fontWeight: 700, fontSize: '14px' } }, track.title),
          h(
            'div',
            { className: 'user-row-sub', style: { fontSize: '12px' } },
            `${track.artist} • ${track.genre} • ${track.duration}s`
          )
        ),
        h(
          'span',
          { className: `badge-pill${isSelected ? ' active' : ''}` },
          isSelected ? 'Selected ✓' : 'Select'
        )
      );
      listWrap.appendChild(row);
    }
  }

  function renderFooter() {
    footerWrap.innerHTML = '';
    const startVal = Number(picked?.start || 0);
    const startLabel = h('span', { style: { fontSize: '12px', fontWeight: 600 } }, `Start from: ${startVal}s`);
    const slider = h('input', {
      type: 'range',
      min: 0,
      max: picked?.file ? 60 : 12,
      step: 1,
      value: startVal,
      disabled: !picked,
      style: { width: '100%' },
      onInput: (e) => {
        if (!picked) return;
        picked.start = Number(e.target.value || 0);
        startLabel.textContent = `Start from: ${picked.start}s`;
        if (previewAudio && Number.isFinite(previewAudio.duration)) {
          previewAudio.currentTime = Math.min(picked.start, Math.max(0, previewAudio.duration - 1));
        }
      },
    });

    const controlsBox = h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: '8px', width: '100%' } },
      picked ? h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, startLabel, h('span', { className: 'user-row-sub', style: { fontSize: '12px' } }, picked.title)) : null,
      picked ? slider : null,
      h(
        'div',
        { style: { display: 'flex', gap: '8px' } },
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
            disabled: !picked,
            onClick: () => {
              if (!picked) return;
              if (picked.file) {
                picked.title = customTitle.trim() || picked.title || 'Custom Song';
                picked.artist = customArtist.trim() || 'Original Sound';
              }
              if (onSelect) onSelect({ ...picked });
              closePicker();
            },
          },
          picked ? `Use "${picked.title}"` : 'Select a song first'
        )
      )
    );
    footerWrap.appendChild(controlsBox);
  }

  document.body.appendChild(backdrop);
  renderBody();
  renderFooter();

  api
    .get('/api/music')
    .then((res) => {
      catalog = Array.isArray(res.tracks) ? res.tracks : [];
    })
    .catch((err) => {
      showToast(err.message || 'Could not load music catalog', true);
    })
    .finally(() => {
      loading = false;
      if (activeTab === 'library') renderBody();
    });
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
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1 } },
            h('span', { className: 'music-disc spinning' }, icons.music(14)),
            h(
              'div',
              { style: { minWidth: 0 } },
              h('div', { style: { fontWeight: 700, fontSize: '13.5px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, selected.title),
              h(
                'div',
                { className: 'user-row-sub', style: { fontSize: '11.5px' } },
                `${selected.artist}${selected.start ? ` • starts @ ${selected.start}s` : ''}`
              )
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
            'Change'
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
          'Add Song / Music (Library or Phone MP3)'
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
