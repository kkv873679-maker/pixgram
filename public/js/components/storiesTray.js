import { api } from '../api.js';
import { icons } from '../icons.js';
import { store } from '../state.js';
import { h, renderAvatar, showToast } from '../utils.js';
import { closeModal, createModalShell } from './modals.js';
import { openCameraCaptureModal, openPhotoStudioModal } from './cameraStudio.js';
import {
  appendMusicToFormData,
  createMusicPickerField,
  openMusicPicker,
  renderPreviewMusicSticker,
} from './musicPicker.js';
import { openStoryViewer } from './storyViewer.js';

export function openCreateStoryModal({ onCreated } = {}) {
  let selectedFile = null;
  let previewUrl = null;
  let selectedMusic = null;
  let audience = 'all';
  let pollEnabled = false;

  const previewStage = h(
    'div',
    { className: 'dropzone', style: { marginBottom: '12px' } },
    icons.camera(38),
    h('strong', {}, 'Select Photo or Video for Your Story'),
    h('span', { className: 'user-row-sub' }, 'Disappears after 24 hours')
  );

  function renderStoryStage() {
    if (!selectedFile || !previewUrl) return;
    previewStage.className = 'preview-stage';
    previewStage.innerHTML = '';
    if (selectedFile.type.startsWith('video/')) {
      previewStage.appendChild(h('video', { src: previewUrl, controls: true, muted: true, playsInline: true }));
    } else {
      previewStage.appendChild(h('img', { src: previewUrl, alt: 'Story preview' }));
    }

    const openSongSheet = () =>
      openMusicPicker({
        current: selectedMusic,
        onSelect: (next) => {
          selectedMusic = next;
          musicField.setValue(next);
          renderStoryStage();
        },
      });

    if (!selectedFile.type.startsWith('video/') && selectedFile.type !== 'image/gif') {
      previewStage.appendChild(
        h(
          'button',
          {
            type: 'button',
            className: 'preview-music-btn',
            style: { right: 'auto', left: '10px' },
            onClick: (e) => {
              e.stopPropagation();
              openPhotoStudioModal({
                file: selectedFile,
                onDone: (editedFile) => {
                  if (previewUrl) URL.revokeObjectURL(previewUrl);
                  selectedFile = editedFile;
                  previewUrl = URL.createObjectURL(editedFile);
                  renderStoryStage();
                },
              });
            },
          },
          icons.brush(14),
          'Draw / Stickers'
        )
      );
    }

    previewStage.appendChild(
      h(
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
      )
    );

    if (selectedMusic) {
      previewStage.appendChild(
        renderPreviewMusicSticker(selectedMusic, {
          onEdit: openSongSheet,
          onRemove: () => {
            selectedMusic = null;
            musicField.setValue(null);
            renderStoryStage();
          },
        })
      );
    }
  }

  const fileInput = h('input', {
    type: 'file',
    accept: 'image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime',
    style: { display: 'none' },
    onChange: () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      selectedFile = f;
      previewUrl = URL.createObjectURL(f);
      renderStoryStage();
    },
  });

  previewStage.addEventListener('click', () => fileInput.click());

  const captionInput = h('input', {
    type: 'text',
    className: 'input',
    placeholder: 'Add text overlay to your story (optional)...',
    maxLength: 200,
  });

  const musicField = createMusicPickerField({
    value: null,
    onChange: (next) => {
      selectedMusic = next;
      renderStoryStage();
    },
  });

  const pollQInput = h('input', { type: 'text', className: 'input', placeholder: 'Poll question...', maxLength: 100 });
  const pollAInput = h('input', { type: 'text', className: 'input', placeholder: 'Option 1', value: 'Yes', maxLength: 40 });
  const pollBInput = h('input', { type: 'text', className: 'input', placeholder: 'Option 2', value: 'No', maxLength: 40 });
  const pollBox = h(
    'div',
    { className: 'music-selected-bar', style: { display: 'none', flexDirection: 'column', alignItems: 'stretch', marginBottom: '10px' } },
    pollQInput,
    h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' } }, pollAInput, pollBInput)
  );

  const audienceAllBtn = h('button', { type: 'button', className: 'pill-tab active', onClick: () => { audience = 'all'; audienceAllBtn.classList.add('active'); audienceCfBtn.classList.remove('active', 'close-friend-pill'); } }, 'Everyone');
  const audienceCfBtn = h('button', { type: 'button', className: 'pill-tab', onClick: () => { audience = 'close_friends'; audienceCfBtn.classList.add('active', 'close-friend-pill'); audienceAllBtn.classList.remove('active'); } }, '★ Close Friends');
  const pollToggleBtn = h('button', {
    type: 'button',
    className: 'pill-tab',
    onClick: () => {
      pollEnabled = !pollEnabled;
      pollToggleBtn.classList.toggle('active', pollEnabled);
      pollBox.style.display = pollEnabled ? 'flex' : 'none';
    },
  }, '+ Poll');

  const submitBtn = h('button', { type: 'submit', className: 'btn btn-primary btn-full' }, 'Share to Your Story');

  const form = h(
    'form',
    {
      onSubmit: async (e) => {
        e.preventDefault();
        if (!selectedFile) {
          showToast('Please select a photo or video first', true);
          return;
        }
        submitBtn.disabled = true;
        submitBtn.textContent = 'Sharing...';
        try {
          const fd = new FormData();
          fd.append('media', selectedFile);
          fd.append('caption_text', captionInput.value.trim());
          fd.append('audience', audience);
          if (pollEnabled && pollQInput.value.trim()) {
            fd.append(
              'sticker_json',
              JSON.stringify({
                type: 'poll',
                question: pollQInput.value.trim(),
                options: [pollAInput.value.trim() || 'Yes', pollBInput.value.trim() || 'No'],
              })
            );
          }
          appendMusicToFormData(fd, selectedMusic);
          await api.upload('/api/stories', 'POST', fd);
          if (previewUrl) URL.revokeObjectURL(previewUrl);
          closeModal();
          showToast(audience === 'close_friends' ? 'Shared to Close Friends ★' : 'Added to your story!');
          if (onCreated) onCreated();
        } catch (err) {
          showToast(err.message, true);
          submitBtn.disabled = false;
          submitBtn.textContent = 'Share to Your Story';
        }
      },
    },
    fileInput,
    previewStage,
    h(
      'div',
      { style: { display: 'flex', gap: '8px', marginBottom: '10px', flexWrap: 'wrap' } },
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          onClick: () =>
            openCameraCaptureModal({
              onCaptured: (camFile) => {
                if (previewUrl) URL.revokeObjectURL(previewUrl);
                selectedFile = camFile;
                previewUrl = URL.createObjectURL(camFile);
                renderStoryStage();
              },
            }),
        },
        icons.camera(15),
        'Camera'
      ),
      audienceAllBtn,
      audienceCfBtn,
      pollToggleBtn
    ),
    pollBox,
    musicField.el,
    h('div', { className: 'field-group' }, captionInput),
    submitBtn
  );

  createModalShell('Add to Story', form);
}

export function createStoriesTray({ onStoryChange } = {}) {
  const tray = h('div', { className: 'stories-tray' });

  async function loadStories() {
    try {
      const data = await api.get('/api/stories');
      const groups = data.groups || [];
      tray.innerHTML = '';

      const myIdx = groups.findIndex((g) => store.user && g.user.id === store.user.id);
      const myGroup = myIdx >= 0 ? groups[myIdx] : null;

      // "Your story" bubble
      if (store.user) {
        const myAvatarWrap = h(
          'div',
          { className: 'story-avatar-wrap' },
          renderAvatar(store.user.avatar_url, 60, {
            ring: Boolean(myGroup),
            seen: myGroup ? !myGroup.has_unseen : false,
            closeFriend: Boolean(myGroup?.has_close_friends),
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'story-add-badge',
              title: 'Add to your story',
              onClick: (e) => {
                e.stopPropagation();
                openCreateStoryModal({
                  onCreated: () => {
                    loadStories();
                    if (onStoryChange) onStoryChange();
                  },
                });
              },
            },
            '+'
          )
        );

        tray.appendChild(
          h(
            'div',
            { className: 'story-bubble' },
            h(
              'button',
              {
                type: 'button',
                onClick: () => {
                  if (myGroup) {
                    openStoryViewer(groups, myIdx, { onUpdate: loadStories });
                  } else {
                    openCreateStoryModal({
                      onCreated: () => {
                        loadStories();
                        if (onStoryChange) onStoryChange();
                      },
                    });
                  }
                },
              },
              myAvatarWrap
            ),
            h('span', { className: 'story-label muted' }, 'Your story')
          )
        );
      }

      groups.forEach((group, idx) => {
        if (store.user && group.user.id === store.user.id) return;
        tray.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: 'story-bubble',
              onClick: () => openStoryViewer(groups, idx, { onUpdate: loadStories }),
            },
            renderAvatar(group.user.avatar_url, 60, {
              ring: true,
              seen: !group.has_unseen,
              closeFriend: Boolean(group.has_close_friends),
            }),
            h(
              'span',
              { className: `story-label${group.has_unseen ? '' : ' muted'}` },
              group.user.username
            )
          )
        );
      });
    } catch {
      // non-fatal
    }
  }

  loadStories();
  tray.reload = loadStories;
  return tray;
}
