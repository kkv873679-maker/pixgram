import { api } from '../api.js';
import { h, showToast } from '../utils.js';
import { closeModal, createModalShell } from './modals.js';
import { createPostCard } from './postCard.js';

export async function openPostDetailModal(postId, { onDeleted } = {}) {
  const container = h('div', {}, h('p', { className: 'user-row-sub' }, 'Loading post...'));
  createModalShell('Post', container);

  try {
    const data = await api.get(`/api/posts/${postId}`);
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
