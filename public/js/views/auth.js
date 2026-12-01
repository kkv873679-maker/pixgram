import { api } from '../api.js';
import { icons } from '../icons.js';
import { navigate, setAuthData, store, toggleTheme } from '../state.js';
import { h, showToast } from '../utils.js';

function loadGoogleIdentityScript() {
  if (window.google?.accounts?.id) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-gsi="1"]');
    if (existing) {
      existing.addEventListener('load', resolve);
      existing.addEventListener('error', reject);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.dataset.gsi = '1';
    script.onload = resolve;
    script.onerror = reject;
    document.head.appendChild(script);
  });
}

export function renderAuthView() {
  let mode = 'login';
  let googleClientId = '';
  const container = h('div', { className: 'auth-page' });

  api
    .get('/api/auth/config')
    .then((cfg) => {
      if (cfg.google_enabled && cfg.google_client_id) {
        googleClientId = cfg.google_client_id;
        renderForm();
      }
    })
    .catch(() => {});

  function renderForm() {
    container.innerHTML = '';
    const isSignup = mode === 'signup';
    let showPass = false;
    let usernameManuallyEdited = false;

    const emailInput = h('input', {
      className: 'input',
      type: 'email',
      placeholder: 'Email (e.g. name@gmail.com)',
      required: true,
      autoComplete: 'email',
    });

    const loginIdentifierInput = h('input', {
      className: 'input',
      type: 'text',
      placeholder: 'Email (Gmail) or username',
      required: true,
      autoComplete: 'username',
    });

    const fullNameInput = h('input', {
      className: 'input',
      type: 'text',
      placeholder: 'Full Name',
      maxLength: 60,
    });

    const signupUsernameInput = h('input', {
      className: 'input',
      type: 'text',
      placeholder: 'Username (auto-filled from Gmail)',
      maxLength: 30,
      autoComplete: 'username',
      onInput: () => {
        usernameManuallyEdited = true;
      },
    });

    if (isSignup) {
      emailInput.addEventListener('input', () => {
        if (usernameManuallyEdited) return;
        const prefix = emailInput.value
          .split('@')[0]
          .toLowerCase()
          .replace(/[^a-z0-9._]/g, '')
          .slice(0, 24);
        signupUsernameInput.value = prefix;
      });
    }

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
      { type: 'submit', className: 'btn btn-primary btn-full', style: { padding: '10px 16px' } },
      isSignup ? 'Create Account' : 'Log in'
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
                  email: emailInput.value.trim(),
                  full_name: fullNameInput.value.trim(),
                  username: signupUsernameInput.value.trim(),
                  password: passwordInput.value,
                })
              : await api.post('/api/auth/login', {
                  identifier: loginIdentifierInput.value.trim(),
                  password: passwordInput.value,
                });
            setAuthData(res);
            navigate('/', { replace: true });
          } catch (err) {
            showToast(err.message, true);
            submitBtn.disabled = false;
            submitBtn.textContent = isSignup ? 'Create Account' : 'Log in';
          }
        },
      },
      isSignup
        ? [
            h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Gmail / Email'), emailInput),
            h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Full Name'), fullNameInput),
            h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Username'), signupUsernameInput),
          ]
        : h(
            'div',
            { className: 'field-group' },
            h('label', { className: 'field-label' }, 'Email (Gmail) or Username'),
            loginIdentifierInput
          ),
      h(
        'div',
        { className: 'field-group' },
        h('label', { className: 'field-label' }, 'Password'),
        h('div', { className: 'password-wrap' }, passwordInput, togglePassBtn)
      ),
      submitBtn
    );

    const googleSlot = h('div', { style: { marginTop: '14px' } });
    if (googleClientId) {
      const btnTarget = h('div', { style: { display: 'flex', justifyContent: 'center' } });
      googleSlot.append(
        h('div', { className: 'auth-divider' }, h('span', {}, 'OR')),
        btnTarget
      );
      loadGoogleIdentityScript()
        .then(() => {
          window.google.accounts.id.initialize({
            client_id: googleClientId,
            callback: async (response) => {
              try {
                const res = await api.post('/api/auth/google', { id_token: response.credential });
                setAuthData(res);
                navigate('/', { replace: true });
              } catch (err) {
                showToast(err.message, true);
              }
            },
          });
          window.google.accounts.id.renderButton(btnTarget, {
            theme: store.theme === 'light' ? 'outline' : 'filled_black',
            size: 'large',
            width: 320,
            text: 'continue_with',
          });
        })
        .catch(() => {});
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
          store.theme === 'light' ? icons.moon(18) : icons.sun(18)
        )
      ),
      h(
        'div',
        { className: 'auth-header' },
        h(
          'div',
          { className: 'brand-wordmark', style: { fontSize: '36px', justifyContent: 'center' } },
          'PixGram'
        ),
        h(
          'p',
          { className: 'user-row-sub', style: { marginTop: '8px', whiteSpace: 'normal' } },
          isSignup
            ? 'Sign up with your Gmail or Email to connect with friends.'
            : 'Log in with your Gmail, Email, or Username.'
        )
      ),
      form,
      googleSlot,
      h(
        'div',
        { style: { textAlign: 'center', marginTop: '16px', paddingTop: '14px', borderTop: '1px solid var(--border-subtle)' } },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm btn-full',
            style: { padding: '9px 14px' },
            onClick: () => {
              mode = isSignup ? 'login' : 'signup';
              renderForm();
            },
          },
          isSignup ? 'Already have an account? Log in' : "New to PixGram? Sign up with Email"
        )
      )
    );

    container.appendChild(card);
  }

  renderForm();
  return container;
}
