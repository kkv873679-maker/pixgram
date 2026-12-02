import { api } from '../api.js';
import { openReelsAt } from '../state.js';
import { h, showToast } from '../utils.js';
import { closeModal, createModalShell } from './modals.js';
import { createPostCard } from './postCard.js';

export async function openPostDetailModal(
  postId,
  { onDeleted, forcePostModal = false, reelList = null } = {}
) {
  const container = h('div', {}, h('p', { className: 'user-row-sub' }, 'Loading post...'));
  createModalShell('Post', container);

  try {
    const data = await api.get(`/api/posts/${postId}`);
    if (!forcePostModal && data.post?.media_type === 'video') {
      closeModal();
      openReelsAt(data.post, reelList);
      return;
    }
    container.innerHTML = '';
    const card = createPostCard(data.post, {
      onDelete: (deletedId) => {
        closeModal();
        if (onDeleted) onDeleted(deletedId);
      },
    });
    card.style.marginBottom = '0';
    card.style.border = 'none';
    container.appendChild(card);
  } catch (err) {
    container.innerHTML = '';
    container.appendChild(h('p', { className: 'user-row-sub' }, err.message));
    showToast(err.message, true);
  }
}

export function openPostOrReel(postOrId, options = {}) {
  if (postOrId && typeof postOrId === 'object') {
    if (postOrId.media_type === 'video' && !options.forcePostModal) {
      closeModal();
      openReelsAt(postOrId, options.reelList || null);
      return;
    }
    return openPostDetailModal(postOrId.id, options);
  }
  return openPostDetailModal(postOrId, options);
}
