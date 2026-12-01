import { api } from '../api.js';
import { openPostDetailModal } from '../components/postDetailModal.js';
import { resolveUrl } from '../config.js';
import { icons } from '../icons.js';
import { notify, openProfile, refreshSession, store } from '../state.js';
import {
  formatRelativeTime,
  h,
  renderAvatar,
  renderVerifiedBadge,
  showToast,
} from '../utils.js';

export function renderNotificationsView() {
  const container = h('div', { className: 'page-container', style: { maxWidth: '640px' } });
  container.appendChild(h('h2', { style: { margin: '4px 4px 12px', fontSize: '20px' } }, 'Notifications'));
  const requestsCard = h('div');
  const card = h('div', { className: 'user-list-card' }, h('div', { className: 'empty-state' }, 'Loading...'));
  container.append(requestsCard, card);

  async function load() {
    try {
      const data = await api.get('/api/notifications');
      requestsCard.innerHTML = '';
      card.innerHTML = '';

      if (store.badges.unread_notifications > 0) {
        api.post('/api/notifications/read').then(() => {
          store.badges.unread_notifications = store.badges.pending_follow_requests || 0;
          notify();
        }).catch(() => {});
      }

      const requests = data.follow_requests || [];
      if (requests.length > 0) {
        const reqList = h('div', { className: 'user-list-card' });
        reqList.appendChild(
          h('div', { style: { padding: '10px 14px', fontWeight: 700, borderBottom: '1px solid var(--border-subtle)' } }, `Follow Requests (${requests.length})`)
        );
        for (const r of requests) {
          reqList.appendChild(
            h(
              'div',
              { className: 'user-row' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'user-row-left',
                  onClick: () => openProfile(r.actor.username),
                },
                renderAvatar(r.actor.avatar_url, 40),
                h(
                  'div',
                  { style: { minWidth: 0 } },
                  h('div', { style: { fontWeight: 700 } }, r.actor.username, r.actor.is_verified ? renderVerifiedBadge() : null),
                  h('div', { className: 'user-row-sub' }, `${r.actor.full_name} • requested to follow you`)
                )
              ),
              h(
                'div',
                { style: { display: 'flex', gap: '6px' } },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-primary btn-sm',
                    onClick: async () => {
                      await api.post(`/api/users/follow-requests/${encodeURIComponent(r.actor.username)}/accept`);
                      showToast(`Accepted @${r.actor.username}`);
                      await refreshSession();
                      load();
                    },
                  },
                  'Confirm'
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-secondary btn-sm',
                    onClick: async () => {
                      await api.del(`/api/users/follow-requests/${encodeURIComponent(r.actor.username)}`);
                      await refreshSession();
                      load();
                    },
                  },
                  'Delete'
                )
              )
            )
          );
        }
        requestsCard.appendChild(reqList);
      }

      if (!data.notifications.length) {
        card.appendChild(
          h(
            'div',
            { className: 'empty-state' },
            icons.heart(false, 40),
            h('h3', {}, 'Activity on your posts'),
            h('p', {}, 'Likes, comments, and new followers will show up here.')
          )
        );
        return;
      }

      for (const n of data.notifications) {
        const actor = n.actor;
        let desc = 'interacted with you';
        if (n.type === 'like') desc = 'liked your post.';
        if (n.type === 'comment') desc = `commented: "${n.comment_text}"`;
        if (n.type === 'follow') desc = 'started following you.';

        let rightEl = null;
        if (n.post_id && n.post_media_url) {
          const thumb =
            n.post_media_type === 'video'
              ? h('video', { src: resolveUrl(n.post_media_url), className: 'notif-thumb', muted: true })
              : h('img', { src: resolveUrl(n.post_media_url), className: 'notif-thumb', alt: 'Post thumbnail' });
          rightEl = h(
            'button',
            { type: 'button', onClick: () => openPostDetailModal(n.post_id) },
            thumb
          );
        } else if (n.type === 'follow') {
          const followBtn = h(
            'button',
            {
              type: 'button',
              className: `btn btn-sm ${actor.is_following ? 'btn-secondary' : 'btn-primary'}`,
              onClick: async () => {
                try {
                  const res = actor.is_following
                    ? await api.del(`/api/users/${encodeURIComponent(actor.username)}/follow`)
                    : await api.post(`/api/users/${encodeURIComponent(actor.username)}/follow`);
                  actor.is_following = res.is_following;
                  followBtn.textContent = actor.is_following ? 'Following' : 'Follow Back';
                  followBtn.className = `btn btn-sm ${actor.is_following ? 'btn-secondary' : 'btn-primary'}`;
                } catch (err) {
                  showToast(err.message, true);
                }
              },
            },
            actor.is_following ? 'Following' : 'Follow Back'
          );
          rightEl = followBtn;
        }

        card.appendChild(
          h(
            'div',
            { className: `notif-row${n.is_read ? '' : ' unread'}` },
            h(
              'div',
              { className: 'user-row-left' },
              h(
                'button',
                { type: 'button', onClick: () => openProfile(actor.username) },
                renderAvatar(actor.avatar_url, 40)
              ),
              h(
                'div',
                { style: { minWidth: 0 } },
                h(
                  'div',
                  { style: { wordBreak: 'break-word' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      style: { fontWeight: 700, marginRight: '5px' },
                      onClick: () => openProfile(actor.username),
                    },
                    actor.username,
                    actor.is_verified ? renderVerifiedBadge() : null
                  ),
                  desc
                ),
                h('div', { className: 'post-time' }, formatRelativeTime(n.created_at))
              )
            ),
            rightEl
          )
        );
      }
    } catch (err) {
      card.innerHTML = '';
      card.appendChild(h('div', { className: 'empty-state' }, err.message));
    }
  }

  load();
  return container;
}
