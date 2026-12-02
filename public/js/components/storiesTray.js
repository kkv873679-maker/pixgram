import { api } from '../api.js';
import { icons } from '../icons.js';
import { store } from '../state.js';
import { h, renderAvatar, showToast } from '../utils.js';
import { closeModal, createModalShell } from './modals.js';
import { appendMusicToFormData, createMusicPickerField } from './musicPicker.js';
import { openStoryViewer } from './storyViewer.js';

export function openCreateStoryModal({ onCreated } = {}) {
  let selectedFile = null;
  let previewUrl = null;
  let selectedMusic = null;

  const previewStage = h(
    'div',
    { className: 'dropzone', style: { marginBottom: '12px' } },
    icons.camera(38),
    h('strong', {}, 'Select Photo or Video for Your Story'),
    h('span', { className: 'user-row-sub' }, 'Disappears after 24 hours')
  );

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
      previewStage.className = 'preview-stage';
      previewStage.innerHTML = '';
      if (f.type.startsWith('video/')) {
        previewStage.appendChild(h('video', { src: previewUrl, controls: true, muted: true, playsInline: true }));
      } else {
        previewStage.appendChild(h('img', { src: previewUrl, alt: 'Story preview' }));
      }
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
    },
  });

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
          appendMusicToFormData(fd, selectedMusic);
          await api.upload('/api/stories', 'POST', fd);
          if (previewUrl) URL.revokeObjectURL(previewUrl);
          closeModal();
          showToast('Added to your story!');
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
    h('div', { className: 'field-group' }, captionInput),
    musicField.el,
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
