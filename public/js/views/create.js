import { api } from '../api.js';
import { openCameraCaptureModal, openPhotoStudioModal } from '../components/cameraStudio.js';
import {
  appendMusicToFormData,
  createMusicPickerField,
  openMusicPicker,
  renderPreviewMusicSticker,
} from '../components/musicPicker.js';
import { icons } from '../icons.js';
import { navigate, store } from '../state.js';
import { h, showToast } from '../utils.js';

const FILTERS = [
  { id: 'none', label: 'Normal', css: 'none' },
  { id: 'warm', label: 'Warm', css: 'sepia(0.28) saturate(1.3) brightness(1.04)' },
  { id: 'cool', label: 'Cool', css: 'hue-rotate(15deg) saturate(1.15) contrast(1.06)' },
  { id: 'bw', label: 'B&W', css: 'grayscale(1) contrast(1.15)' },
  { id: 'vivid', label: 'Vivid', css: 'saturate(1.65) contrast(1.1)' },
  { id: 'vintage', label: 'Vintage', css: 'sepia(0.45) contrast(0.95) brightness(1.05)' },
];

async function applyCanvasFilter(file, cssFilter) {
  if (!cssFilter || cssFilter === 'none') return file;
  const imgUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = imgUrl;
    });

    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.filter = cssFilter;
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    return new File([blob], 'filtered.jpg', { type: 'image/jpeg' });
  } finally {
    URL.revokeObjectURL(imgUrl);
  }
}

export function renderCreateView() {
  let createType = 'post'; // 'post' | 'story'
  let items = []; // [{ file, url, isVideo, isGif, filter }]
  let activeIdx = 0;
  let selectedMusic = store.pendingAudio ? { ...store.pendingAudio } : null;
  store.pendingAudio = null;
  let storyAudience = 'all';
  let storyPollEnabled = false;
  let disableComments = false;
  let hideLikes = false;

  const container = h('div', { className: 'page-container' });
  const card = h('div', { className: 'create-card' });
  container.appendChild(card);

  const fileInput = h('input', {
    type: 'file',
    multiple: true,
    accept: 'image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime',
    style: { display: 'none' },
    onChange: () => {
      const picked = Array.from(fileInput.files || []);
      if (!picked.length) return;
      if (createType === 'story') {
        clearItems();
        const f = picked[0];
        items = [
          {
            file: f,
            url: URL.createObjectURL(f),
            isVideo: f.type.startsWith('video/'),
            isGif: f.type === 'image/gif',
            filter: FILTERS[0],
          },
        ];
        activeIdx = 0;
      } else {
        const remaining = Math.max(0, 10 - items.length);
        for (const f of picked.slice(0, remaining)) {
          items.push({
            file: f,
            url: URL.createObjectURL(f),
            isVideo: f.type.startsWith('video/'),
            isGif: f.type === 'image/gif',
            filter: FILTERS[0],
          });
        }
        if (activeIdx >= items.length) activeIdx = Math.max(0, items.length - 1);
      }
      fileInput.value = '';
      renderInner();
    },
  });

  function clearItems() {
    for (const it of items) URL.revokeObjectURL(it.url);
    items = [];
    activeIdx = 0;
  }

  const captionInput = h('textarea', {
    className: 'textarea',
    placeholder: 'Write a caption...',
    maxLength: 2200,
  });

  const locationInput = h('input', {
    type: 'text',
    className: 'input',
    placeholder: 'Add location (optional)',
    maxLength: 100,
  });

  const taggedInput = h('input', {
    type: 'text',
    className: 'input',
    placeholder: 'Tag people (@user1, @user2)...',
    maxLength: 200,
  });

  const pollQuestionInput = h('input', {
    type: 'text',
    className: 'input',
    placeholder: 'Ask a poll question...',
    maxLength: 100,
  });
  const pollOptAInput = h('input', { type: 'text', className: 'input', placeholder: 'Option 1 (e.g. Yes)', maxLength: 40, value: 'Yes' });
  const pollOptBInput = h('input', { type: 'text', className: 'input', placeholder: 'Option 2 (e.g. No)', maxLength: 40, value: 'No' });

  const musicField = createMusicPickerField({
    value: selectedMusic,
    onChange: (next) => {
      selectedMusic = next;
      if (items.length) renderInner();
    },
  });

  function pushCapturedFile(f) {
    if (!f) return;
    if (createType === 'story') {
      clearItems();
      items = [
        {
          file: f,
          url: URL.createObjectURL(f),
          isVideo: f.type.startsWith('video/'),
          isGif: f.type === 'image/gif',
          filter: FILTERS[0],
        },
      ];
      activeIdx = 0;
    } else if (items.length < 10) {
      items.push({
        file: f,
        url: URL.createObjectURL(f),
        isVideo: f.type.startsWith('video/'),
        isGif: f.type === 'image/gif',
        filter: FILTERS[0],
      });
      activeIdx = items.length - 1;
    }
    renderInner();
  }

  function renderInner() {
    card.innerHTML = '';
    fileInput.multiple = createType === 'post';

    card.appendChild(
      h(
        'div',
        { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' } },
        h('h2', { style: { margin: 0, fontSize: '18px' } }, createType === 'story' ? 'New Story (24h)' : 'New Post or Reel'),
        h(
          'div',
          { style: { display: 'flex', gap: '6px' } },
          h(
            'button',
            {
              type: 'button',
              className: `pill-tab${createType === 'post' ? ' active' : ''}`,
              onClick: () => {
                createType = 'post';
                renderInner();
              },
            },
            'Post / Carousel'
          ),
          h(
            'button',
            {
              type: 'button',
              className: `pill-tab${createType === 'story' ? ' active' : ''}`,
              onClick: () => {
                createType = 'story';
                if (items.length > 1) {
                  for (let i = 1; i < items.length; i += 1) URL.revokeObjectURL(items[i].url);
                  items = items.slice(0, 1);
                  activeIdx = 0;
                }
                renderInner();
              },
            },
            'Story'
          )
        )
      )
    );
    card.appendChild(fileInput);

    if (!items.length) {
      card.appendChild(
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
          h(
            'button',
            {
              type: 'button',
              className: 'dropzone',
              style: { width: '100%' },
              onClick: () => fileInput.click(),
            },
            icons.camera(42),
            h(
              'strong',
              {},
              createType === 'story'
                ? 'Tap to pick a Photo or Video for Story'
                : 'Tap to pick Photos (Carousel) or Video Reel'
            ),
            h('span', { className: 'user-row-sub' }, 'Up to 10 photos/videos • JPG, PNG, WebP, GIF, MP4, WebM')
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-full',
              style: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' },
              onClick: () => openCameraCaptureModal({ onCaptured: pushCapturedFile }),
            },
            icons.camera(18),
            'Open Live Camera (Photo / Reel)'
          )
        )
      );
      return;
    }

    const active = items[activeIdx];
    let previewMedia;
    if (active.isVideo) {
      previewMedia = h('video', {
        src: active.url,
        controls: true,
        muted: true,
        playsInline: true,
      });
    } else {
      previewMedia = h('img', {
        src: active.url,
        alt: 'Preview',
        style: { filter: active.filter.css },
      });
    }

    const openSongSheet = () =>
      openMusicPicker({
        current: selectedMusic,
        onSelect: (next) => {
          selectedMusic = next;
          musicField.setValue(next);
          renderInner();
        },
      });

    const previewMusicBtn = h(
      'button',
      {
        type: 'button',
        className: 'preview-music-btn',
        onClick: (e) => {
          e.stopPropagation();
          openSongSheet();
        },
      },
      icons.music(15),
      selectedMusic ? 'Edit Music' : 'Add Music'
    );

    const previewSticker = selectedMusic
      ? renderPreviewMusicSticker(selectedMusic, {
          onEdit: openSongSheet,
          onRemove: () => {
            selectedMusic = null;
            musicField.setValue(null);
            renderInner();
          },
        })
      : null;

    const studioEditBtn = !active.isVideo && !active.isGif
      ? h(
          'button',
          {
            type: 'button',
            className: 'preview-music-btn',
            style: { right: 'auto', left: '10px' },
            onClick: (e) => {
              e.stopPropagation();
              openPhotoStudioModal({
                file: active.file,
                onDone: (editedFile) => {
                  URL.revokeObjectURL(active.url);
                  active.file = editedFile;
                  active.url = URL.createObjectURL(editedFile);
                  active.filter = FILTERS[0];
                  renderInner();
                },
              });
            },
          },
          icons.brush(14),
          'Draw / Stickers'
        )
      : null;

    card.appendChild(
      h('div', { className: 'preview-stage' }, previewMedia, studioEditBtn, previewMusicBtn, previewSticker)
    );

    // Multi-item Carousel thumbnails + Add more button
    if (createType === 'post') {
      const thumbStrip = h('div', { className: 'create-thumb-strip' });
      items.forEach((it, idx) => {
        const thumbMedia = it.isVideo
          ? h('video', { src: it.url, muted: true })
          : h('img', { src: it.url, alt: `Slide ${idx + 1}`, style: { filter: it.filter.css } });

        thumbStrip.appendChild(
          h(
            'div',
            {
              className: `create-thumb-box${idx === activeIdx ? ' active' : ''}`,
              onClick: () => {
                activeIdx = idx;
                renderInner();
              },
            },
            thumbMedia,
            h(
              'button',
              {
                type: 'button',
                className: 'create-thumb-remove',
                onClick: (e) => {
                  e.stopPropagation();
                  URL.revokeObjectURL(it.url);
                  items.splice(idx, 1);
                  activeIdx = Math.max(0, Math.min(activeIdx, items.length - 1));
                  renderInner();
                },
              },
              '×'
            )
          )
        );
      });

      if (items.length < 10) {
        thumbStrip.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: 'create-thumb-box',
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'var(--surface-elevated)',
                fontWeight: 700,
                fontSize: '22px',
              },
              title: 'Add another photo or video',
              onClick: () => fileInput.click(),
            },
            '+'
          )
        );
      }

      card.appendChild(thumbStrip);
    }

    if (!active.isVideo && !active.isGif) {
      const strip = h('div', { className: 'filter-strip' });
      for (const f of FILTERS) {
        strip.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: `filter-chip${active.filter.id === f.id ? ' active' : ''}`,
              onClick: () => {
                active.filter = f;
                previewMedia.style.filter = f.css;
                renderInner();
              },
            },
            f.label
          )
        );
      }
      card.appendChild(strip);
    }

    const submitLabel =
      createType === 'story'
        ? 'Share to Story'
        : items.length > 1
        ? `Share Carousel (${items.length})`
        : active.isVideo
        ? 'Share Reel'
        : 'Share Post';

    const submitBtn = h('button', { type: 'submit', className: 'btn btn-primary btn-full' }, submitLabel);

    captionInput.placeholder =
      createType === 'story' ? 'Add text overlay on story (optional)...' : 'Write a caption...';

    const form = h(
      'form',
      {
        onSubmit: async (e) => {
          e.preventDefault();
          if (!items.length) return;
          submitBtn.disabled = true;
          submitBtn.textContent = 'Uploading...';
          try {
            const fd = new FormData();
            for (const it of items) {
              let f = it.file;
              if (!it.isVideo && !it.isGif && it.filter.id !== 'none') {
                f = await applyCanvasFilter(it.file, it.filter.css);
              }
              fd.append('media', f);
            }

            appendMusicToFormData(fd, selectedMusic);

            if (createType === 'story') {
              fd.append('caption_text', captionInput.value.trim());
              fd.append('audience', storyAudience);
              if (storyPollEnabled && pollQuestionInput.value.trim()) {
                fd.append(
                  'sticker_json',
                  JSON.stringify({
                    type: 'poll',
                    question: pollQuestionInput.value.trim(),
                    options: [
                      pollOptAInput.value.trim() || 'Yes',
                      pollOptBInput.value.trim() || 'No',
                    ],
                  })
                );
              }
              await api.upload('/api/stories', 'POST', fd);
              clearItems();
              selectedMusic = null;
              musicField.setValue(null);
              showToast('Story published!');
              navigate('/');
            } else {
              fd.append('caption', captionInput.value.trim());
              fd.append('location', locationInput.value.trim());
              fd.append('tagged_users', taggedInput.value.trim());
              fd.append('comments_disabled', disableComments ? 'true' : 'false');
              fd.append('hide_likes', hideLikes ? 'true' : 'false');
              await api.upload('/api/posts', 'POST', fd);
              clearItems();
              selectedMusic = null;
              musicField.setValue(null);
              showToast(items.length > 1 ? 'Carousel shared!' : 'Post shared!');
              navigate('/');
            }
          } catch (err) {
            showToast(err.message, true);
            submitBtn.disabled = false;
            submitBtn.textContent = submitLabel;
          }
        },
      },
      musicField.el,
      h(
        'div',
        { className: 'field-group' },
        h(
          'div',
          { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
          h('label', { className: 'field-label' }, createType === 'story' ? 'Story Text' : 'Caption'),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              onClick: async (e) => {
                const btn = e.currentTarget;
                btn.disabled = true;
                btn.textContent = 'Thinking...';
                try {
                  const topic =
                    captionInput.value.trim() ||
                    locationInput.value.trim() ||
                    (active.isVideo ? 'reel video' : 'photo post');
                  const res = await api.post('/api/ai/chat', { prompt: topic, mode: 'caption' });
                  captionInput.value = res.reply;
                  showToast('PixAI caption generated!');
                } catch (err) {
                  showToast(err.message, true);
                } finally {
                  btn.disabled = false;
                  btn.textContent = '✨ AI Caption';
                }
              },
            },
            '✨ AI Caption'
          )
        ),
        captionInput
      ),
      createType === 'story'
        ? h(
            'div',
            { className: 'field-group' },
            h(
              'div',
              { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' } },
              h(
                'button',
                {
                  type: 'button',
                  className: `pill-tab${storyAudience === 'all' ? ' active' : ''}`,
                  onClick: () => { storyAudience = 'all'; renderInner(); },
                },
                'Everyone'
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: `pill-tab${storyAudience === 'close_friends' ? ' active close-friend-pill' : ''}`,
                  onClick: () => { storyAudience = 'close_friends'; renderInner(); },
                },
                '★ Close Friends'
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: `pill-tab${storyPollEnabled ? ' active' : ''}`,
                  onClick: () => { storyPollEnabled = !storyPollEnabled; renderInner(); },
                },
                '+ Poll Sticker'
              )
            ),
            storyPollEnabled
              ? h(
                  'div',
                  { className: 'music-selected-bar', style: { flexDirection: 'column', alignItems: 'stretch' } },
                  pollQuestionInput,
                  h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' } }, pollOptAInput, pollOptBInput)
                )
              : null
          )
        : null,
      createType === 'post'
        ? h(
            'div',
            {},
            h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Location'), locationInput),
            h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Tag People'), taggedInput),
            h(
              'div',
              { style: { display: 'flex', gap: '14px', flexWrap: 'wrap', marginBottom: '12px', fontSize: '13px' } },
              h(
                'label',
                { style: { display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' } },
                h('input', {
                  type: 'checkbox',
                  checked: disableComments,
                  onChange: (e) => { disableComments = e.target.checked; },
                }),
                'Turn off commenting'
              ),
              h(
                'label',
                { style: { display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' } },
                h('input', {
                  type: 'checkbox',
                  checked: hideLikes,
                  onChange: (e) => { hideLikes = e.target.checked; },
                }),
                'Hide like count'
              )
            )
          )
        : null,
      submitBtn
    );

    card.appendChild(form);
  }

  renderInner();
  return container;
}
