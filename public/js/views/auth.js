import { api } from '../api.js';
import { icons } from '../icons.js';
import { navigate, setAuthData, store, toggleTheme } from '../state.js';
import { h, showToast } from '../utils.js';

export function renderAuthView() {
  let mode = 'login';
  const container = h('div', { className: 'auth-page' });

  function renderForm() {
    container.innerHTML = '';
    const isSignup = mode === 'signup';
    let showPass = false;

    const identifierInput = h('input', {
      className: 'input',
      type: 'text',
      placeholder: isSignup ? 'Username (e.g. rahul_99)' : 'Phone number, username, or email',
      required: true,
      autoComplete: 'username',
    });
    const fullNameInput = h('input', {
      className: 'input',
      type: 'text',
      placeholder: 'Full Name',
      maxLength: 60,
    });
    const emailInput = h('input', {
      className: 'input',
      type: 'email',
      placeholder: 'Email',
      required: true,
      autoComplete: 'email',
    });
    const passwordInput = h('input', {
      className: 'input',
      type: 'password',
      placeholder: 'Password (min 6 chars)',
      required: true,
      minLength: 6,
      autoComplete: isSignup ? 'new-password' : 'current-password',
    });

    const togglePassBtn = h(
      'button',
      {
        type: 'button',
        className: 'password-toggle',
        onClick: () => {
          showPass = !showPass;
          passwordInput.type = showPass ? 'text' : 'password';
          togglePassBtn.textContent = showPass ? 'Hide' : 'Show';
        },
      },
      'Show'
    );

    const submitBtn = h(
      'button',
      { type: 'submit', className: 'btn btn-primary btn-full' },
      isSignup ? 'Sign Up' : 'Log in'
    );

    const form = h(
      'form',
      {
        onSubmit: async (e) => {
          e.preventDefault();
          submitBtn.disabled = true;
          submitBtn.textContent = isSignup ? 'Creating account...' : 'Logging in...';
          try {
            const res = isSignup
              ? await api.post('/api/auth/register', {
                  username: identifierInput.value.trim(),
                  full_name: fullNameInput.value.trim(),
                  email: emailInput.value.trim(),
                  password: passwordInput.value,
                })
              : await api.post('/api/auth/login', {
                  identifier: identifierInput.value.trim(),
                  password: passwordInput.value,
                });
            setAuthData(res);
            navigate('/', { replace: true });
          } catch (err) {
            showToast(err.message, true);
            submitBtn.disabled = false;
            submitBtn.textContent = isSignup ? 'Sign Up' : 'Log in';
          }
        },
      },
      h('div', { className: 'field-group' }, identifierInput),
      isSignup ? h('div', { className: 'field-group' }, fullNameInput) : null,
      isSignup ? h('div', { className: 'field-group' }, emailInput) : null,
      h('div', { className: 'field-group' }, h('div', { className: 'password-wrap' }, passwordInput, togglePassBtn)),
      submitBtn
    );

    async function demoLogin(username) {
      try {
        const res = await api.post('/api/auth/login', {
          identifier: username,
          password: 'vibegram123',
        });
        setAuthData(res);
        navigate('/', { replace: true });
      } catch (err) {
        showToast(err.message, true);
      }
    }

    const card = h(
      'div',
      { className: 'auth-card' },
      h(
        'div',
        { style: { display: 'flex', justifyContent: 'flex-end', marginBottom: '2px' } },
        h(
          'button',
          {
            type: 'button',
            className: 'icon-btn',
            title: 'Switch Theme',
            onClick: toggleTheme,
          },
          store.theme === 'dark' ? icons.sun(18) : icons.moon(18)
        )
      ),
      h(
        'div',
        { className: 'auth-header' },
        h(
          'div',
          { className: 'brand-wordmark', style: { fontSize: '34px', justifyContent: 'center' } },
          'PixGram'
        ),
        h(
          'p',
          { className: 'user-row-sub', style: { marginTop: '6px' } },
          isSignup
            ? 'Sign up to see photos, stories, and reels from friends.'
            : 'Log in to share photos, stories, and reels.'
        )
      ),
      form,
      h(
        'div',
        { style: { textAlign: 'center', marginTop: '14px' } },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm btn-full',
            onClick: () => {
              mode = isSignup ? 'login' : 'signup';
              renderForm();
            },
          },
          isSignup ? 'Have an account? Log in' : "Don't have an account? Sign up"
        )
      ),
      h(
        'div',
        { className: 'auth-demo-box' },
        h('div', { className: 'field-label', style: { textAlign: 'center' } }, '1-Tap Demo Login (no password needed)'),
        h(
          'div',
          { className: 'demo-btn-grid' },
          h(
            'button',
            { type: 'button', className: 'btn btn-secondary btn-sm', onClick: () => demoLogin('aarav_clicks') },
            '@aarav_clicks'
          ),
          h(
            'button',
            { type: 'button', className: 'btn btn-secondary btn-sm', onClick: () => demoLogin('priya_vibes') },
            '@priya_vibes'
          )
        ),
        h(
          'div',
          { className: 'user-row-sub', style: { textAlign: 'center', marginTop: '8px' } },
          'Demo password: ',
          h('strong', {}, 'vibegram123')
        )
      )
    );

    container.appendChild(card);
  }

  renderForm();
  return container;
}
