import { api } from '../api.js';
import { icons } from '../icons.js';
import { store } from '../state.js';
import { formatRelativeTime, h, showToast } from '../utils.js';

const QUICK_PROMPTS = [
  'Travel photo ke liye caption aur hashtags likho',
  'Trending posts dikhao',
  'Mere profile stats aur bio ideas do',
  'Video call aur Vanish private chat kaise use karein?',
];

export function renderAiView() {
  const shell = h('div', { className: 'ai-chat-shell' });

  const header = h(
    'div',
    { className: 'dm-pane-header' },
    h(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
      icons.aiRing(24),
      h('span', {}, 'PixAI Assistant')
    ),
    h(
      'button',
      {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        onClick: async () => {
          try {
            await api.del('/api/ai/messages');
            await loadHistory();
            showToast('PixAI chat cleared');
          } catch (err) {
            showToast(err.message, true);
          }
        },
      },
      'New Chat'
    )
  );

  const messagesScroll = h('div', { className: 'dm-messages-scroll' });
  const promptInput = h('input', {
    type: 'text',
    placeholder: 'Ask PixAI anything (Hindi or English)...',
    maxLength: 1000,
  });
  const sendBtn = h('button', { type: 'submit', className: 'btn btn-primary btn-sm' }, 'Ask');

  async function askPixAi(text) {
    if (!text) return;
    sendBtn.disabled = true;
    sendBtn.textContent = '...';

    // Optimistic append user message
    messagesScroll.querySelector('.ai-hero-banner')?.remove();
    messagesScroll.appendChild(
      h(
        'div',
        { className: 'dm-bubble-wrap mine' },
        h('div', { className: 'dm-bubble' }, text),
        h('span', { className: 'post-time' }, 'just now')
      )
    );
    messagesScroll.scrollTop = messagesScroll.scrollHeight;

    try {
      const res = await api.post('/api/ai/chat', { prompt: text, mode: 'chat' });
      messagesScroll.appendChild(
        h(
          'div',
          { className: 'dm-bubble-wrap theirs' },
          h('div', { className: 'ai-bubble-assistant' }, res.reply),
          h('span', { className: 'post-time' }, 'just now')
        )
      );
      messagesScroll.scrollTop = messagesScroll.scrollHeight;
    } catch (err) {
      showToast(err.message, true);
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = 'Ask';
    }
  }

  const composer = h(
    'form',
    {
      className: 'dm-composer',
      onSubmit: async (e) => {
        e.preventDefault();
        const text = promptInput.value.trim();
        if (!text) return;
        promptInput.value = '';
        await askPixAi(text);
      },
    },
    promptInput,
    sendBtn
  );

  async function loadHistory() {
    try {
      const data = await api.get('/api/ai/messages');
      messagesScroll.innerHTML = '';

      if (!data.messages.length) {
        messagesScroll.appendChild(
          h(
            'div',
            { className: 'ai-hero-banner' },
            h('div', { style: { display: 'flex', justifyContent: 'center', marginBottom: '10px' } }, icons.aiRing(54)),
            h('h3', { style: { margin: '0 0 6px' } }, `Hi @${store.user?.username || 'creator'}, I'm PixAI`),
            h(
              'p',
              { className: 'user-row-sub', style: { whiteSpace: 'normal' } },
              'Your built-in Meta-style AI for captions, hashtags, trending creators, bio ideas & help.'
            ),
            h(
              'div',
              { className: 'ai-prompt-chips' },
              ...QUICK_PROMPTS.map((q) =>
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'ai-chip',
                    onClick: () => askPixAi(q),
                  },
                  q
                )
              )
            )
          )
        );
        return;
      }

      for (const m of data.messages) {
        if (m.role === 'user') {
          messagesScroll.appendChild(
            h(
              'div',
              { className: 'dm-bubble-wrap mine' },
              h('div', { className: 'dm-bubble' }, m.text),
              h('span', { className: 'post-time' }, formatRelativeTime(m.created_at))
            )
          );
        } else {
          messagesScroll.appendChild(
            h(
              'div',
              { className: 'dm-bubble-wrap theirs' },
              h('div', { className: 'ai-bubble-assistant' }, m.text),
              h('span', { className: 'post-time' }, formatRelativeTime(m.created_at))
            )
          );
        }
      }
      messagesScroll.scrollTop = messagesScroll.scrollHeight;
    } catch (err) {
      showToast(err.message, true);
    }
  }

  shell.append(header, messagesScroll, composer);
  loadHistory();
  return shell;
}
