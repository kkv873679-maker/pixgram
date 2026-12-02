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
  let mode = 'login'; // 'login' | 'signup' | 'forgot'
  let googleClientId = '';
  let forgotLookup = null;
  let forgotIdentifier = '';
  let activeRecoveryTab = 'otp';
  let otpMessage = '';
  let signupResultPending = null;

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

  function makePasswordField(placeholder, autoComplete = 'current-password') {
    let showPass = false;
    const input = h('input', {
      className: 'input',
      type: 'password',
      placeholder,
      required: true,
      minLength: 6,
      autoComplete,
    });
    const toggleBtn = h(
      'button',
      {
        type: 'button',
        className: 'password-toggle',
        onClick: () => {
          showPass = !showPass;
          input.type = showPass ? 'text' : 'password';
          toggleBtn.textContent = showPass ? 'Hide' : 'Show';
        },
      },
      'Show'
    );
    return { input, wrap: h('div', { className: 'password-wrap' }, input, toggleBtn) };
  }

  function renderBackupSavedCard(authRes) {
    container.innerHTML = '';
    const key = authRes.backup_recovery_key || '';
    const card = h(
      'div',
      { className: 'auth-card' },
      h(
        'div',
        { className: 'auth-header' },
        h('div', { style: { display: 'inline-flex', padding: '12px', borderRadius: '50%', background: 'var(--bg-elevated)', marginBottom: '10px' } }, icons.lock(28)),
        h('div', { className: 'brand-wordmark', style: { fontSize: '26px', justifyContent: 'center' } }, 'Save Your Backup Key'),
        h(
          'p',
          { className: 'user-row-sub', style: { marginTop: '8px', whiteSpace: 'normal', lineHeight: '1.45' } },
          'Agar kabhi password bhool jao toh bina naya email banaye isi Backup Key se apna account turant recover kar sakte ho. Iska screenshot le lo ya copy karke rakho:'
        )
      ),
      h(
        'div',
        {
          style: {
            margin: '14px 0',
            padding: '14px',
            borderRadius: '12px',
            border: '1px dashed var(--accent-primary)',
            background: 'var(--bg-elevated)',
            textAlign: 'center',
            fontFamily: 'monospace',
            fontSize: '22px',
            fontWeight: '800',
            letterSpacing: '2px',
          },
        },
        key
      ),
      h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-full',
            onClick: async () => {
              try {
                await navigator.clipboard.writeText(key);
                showToast('Backup key copied!');
              } catch {
                showToast(`Copy manually: ${key}`);
              }
            },
          },
          'Copy Backup Recovery Key'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-full',
            onClick: () => {
              signupResultPending = null;
              setAuthData(authRes);
              navigate('/', { replace: true });
            },
          },
          'Saved! Open PixGram'
        )
      )
    );
    container.appendChild(card);
  }

  function renderForgotView() {
    container.innerHTML = '';

    const idInput = h('input', {
      className: 'input',
      type: 'text',
      value: forgotIdentifier,
      placeholder: 'Email (Gmail) or @username',
      required: true,
      autoComplete: 'username',
    });

    const lookupBtn = h(
      'button',
      { type: 'submit', className: 'btn btn-primary btn-full', style: { padding: '10px 16px' } },
      forgotLookup ? 'Search Another Account' : 'Find Account'
    );

    const lookupForm = h(
      'form',
      {
        onSubmit: async (e) => {
          e.preventDefault();
          const id = idInput.value.trim();
          if (!id) return;
          lookupBtn.disabled = true;
          lookupBtn.textContent = 'Checking...';
          try {
            const res = await api.post('/api/auth/forgot-password/lookup', { identifier: id });
            forgotIdentifier = id;
            forgotLookup = res;
            otpMessage = '';
            activeRecoveryTab = 'otp';
            renderForgotView();
          } catch (err) {
            showToast(err.message, true);
            lookupBtn.disabled = false;
            lookupBtn.textContent = forgotLookup ? 'Search Another Account' : 'Find Account';
          }
        },
      },
      h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Email, Mobile Number, or Username'), idInput),
      lookupBtn
    );

    let resetSection = null;
    if (forgotLookup) {
      const methods = [];
      methods.push({ id: 'otp', label: 'Email / Mobile OTP' });
      if (forgotLookup.hasBackupKey) methods.push({ id: 'backup_key', label: 'Backup Key' });
      if (forgotLookup.hasQuestion) methods.push({ id: 'question', label: 'Security Question' });

      const tabsRow = h(
        'div',
        { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '12px' } },
        ...methods.map((m) =>
          h(
            'button',
            {
              type: 'button',
              className: activeRecoveryTab === m.id ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm',
              onClick: () => {
                activeRecoveryTab = m.id;
                renderForgotView();
              },
            },
            m.label
          )
        )
      );

      let otpTriggerBlock = null;
      if (activeRecoveryTab === 'otp') {
        const makeOtpBtn = (channel, label) => {
          const btn = h(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-full',
              style: { marginBottom: '8px' },
              onClick: async () => {
                btn.disabled = true;
                btn.textContent = 'Sending OTP...';
                try {
                  const res = await api.post('/api/auth/forgot-password', {
                    identifier: forgotIdentifier,
                    channel,
                  });
                  otpMessage = res.message || 'OTP sent!';
                  showToast(otpMessage);
                  renderForgotView();
                } catch (err) {
                  otpMessage = `Error: ${err.message}`;
                  showToast(err.message, true);
                  renderForgotView();
                }
              },
            },
            label
          );
          return btn;
        };

        const channelBtns = [];
        if (forgotLookup.hasEmail) {
          channelBtns.push(makeOtpBtn('email', `Send OTP to Email (${forgotLookup.maskedEmail})`));
        }
        if (forgotLookup.hasPhone) {
          channelBtns.push(makeOtpBtn('sms', `Send OTP to Mobile (${forgotLookup.maskedPhone})`));
        }
        if (forgotLookup.hasEmail && forgotLookup.hasPhone) {
          channelBtns.push(makeOtpBtn('both', 'Send OTP to Both (Email & Mobile)'));
        }

        otpTriggerBlock = h(
          'div',
          {},
          ...channelBtns,
          !forgotLookup.hasPhone
            ? h(
                'div',
                { style: { fontSize: '12px', color: 'var(--text-secondary)', marginBottom: '8px' } },
                'Mobile SMS OTP ke liye pehle Profile -> Edit Profile me apna mobile number add karein.'
              )
            : null,
          otpMessage
            ? h(
                'div',
                {
                  style: {
                    padding: '9px 11px',
                    borderRadius: '10px',
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                    fontSize: '12.5px',
                    lineHeight: '1.4',
                    marginBottom: '10px',
                  },
                },
                otpMessage
              )
            : null
        );
      }

      const secretPlaceholder =
        activeRecoveryTab === 'question'
          ? 'Enter your secret answer'
          : activeRecoveryTab === 'backup_key'
            ? 'Enter Backup Key (e.g. PG-XXXX-XXXX)'
            : 'Enter 6-digit OTP received on Email / Mobile';
      const secretLabel =
        activeRecoveryTab === 'question'
          ? `Question: ${forgotLookup.question}`
          : activeRecoveryTab === 'backup_key'
            ? 'Backup Recovery Key'
            : '6-Digit OTP Code (Email / SMS)';

      const secretInput = h('input', {
        className: 'input',
        type: 'text',
        placeholder: secretPlaceholder,
        required: true,
        autoComplete: 'off',
      });
      const newPassField = makePasswordField('New Password (min 6 chars)', 'new-password');
      const resetSubmitBtn = h(
        'button',
        { type: 'submit', className: 'btn btn-primary btn-full', style: { padding: '10px 16px' } },
        'Reset Password & Log in'
      );

      const resetForm = h(
        'form',
        {
          onSubmit: async (e) => {
            e.preventDefault();
            resetSubmitBtn.disabled = true;
            resetSubmitBtn.textContent = 'Resetting password...';
            try {
              const res = await api.post('/api/auth/reset-password', {
                identifier: forgotIdentifier,
                method: activeRecoveryTab,
                secret: secretInput.value.trim(),
                newPassword: newPassField.input.value,
              });
              showToast('Password updated! Logging you in...');
              setAuthData(res);
              navigate('/', { replace: true });
            } catch (err) {
              showToast(err.message, true);
              resetSubmitBtn.disabled = false;
              resetSubmitBtn.textContent = 'Reset Password & Log in';
            }
          },
        },
        h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, secretLabel), secretInput),
        h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'New Password'), newPassField.wrap),
        resetSubmitBtn
      );

      resetSection = h(
        'div',
        { style: { marginTop: '14px', paddingTop: '14px', borderTop: '1px solid var(--border-subtle)' } },
        h(
          'div',
          { style: { fontSize: '13px', marginBottom: '10px', color: 'var(--text-secondary)' } },
          `Account: @${forgotLookup.username} (${forgotLookup.maskedEmail}${forgotLookup.maskedPhone ? ` · ${forgotLookup.maskedPhone}` : ''})`
        ),
        tabsRow,
        otpTriggerBlock,
        resetForm
      );
    }

    const card = h(
      'div',
      { className: 'auth-card' },
      h(
        'div',
        { className: 'auth-header' },
        h('div', { style: { display: 'inline-flex', padding: '12px', borderRadius: '50%', border: '2px solid var(--text-primary)', marginBottom: '10px' } }, icons.lock(24)),
        h('div', { style: { fontSize: '18px', fontWeight: '700' } }, 'Trouble logging in?'),
        h(
          'p',
          { className: 'user-row-sub', style: { marginTop: '6px', whiteSpace: 'normal', lineHeight: '1.4' } },
          'Apna Email ya Username daalein. Security Question, Backup Key, ya 6-digit OTP code se password reset karein.'
        )
      ),
      lookupForm,
      resetSection,
      h(
        'div',
        { style: { textAlign: 'center', marginTop: '16px', paddingTop: '14px', borderTop: '1px solid var(--border-subtle)' } },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm btn-full',
            onClick: () => {
              forgotLookup = null;
              otpMessage = '';
              mode = 'login';
              renderForm();
            },
          },
          'Back to Log in'
        )
      )
    );

    container.appendChild(card);
  }

  function renderForm() {
    if (signupResultPending) {
      renderBackupSavedCard(signupResultPending);
      return;
    }
    if (mode === 'forgot') {
      renderForgotView();
      return;
    }

    container.innerHTML = '';
    const isSignup = mode === 'signup';
    let usernameManuallyEdited = false;

    const emailInput = h('input', {
      className: 'input',
      type: 'email',
      placeholder: 'Email (e.g. name@gmail.com)',
      required: true,
      autoComplete: 'email',
    });

    const phoneInput = h('input', {
      className: 'input',
      type: 'tel',
      placeholder: 'Mobile Number (e.g. 9876543210)',
      maxLength: 20,
      autoComplete: 'tel',
    });

    const loginIdentifierInput = h('input', {
      className: 'input',
      type: 'text',
      placeholder: 'Email, Mobile Number, or Username',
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

    const recoveryQuestionInput = h('input', {
      className: 'input',
      type: 'text',
      placeholder: 'e.g. Favourite school friend or city?',
      maxLength: 120,
    });
    const recoveryAnswerInput = h('input', {
      className: 'input',
      type: 'text',
      placeholder: 'Secret answer (used if you forget password)',
      maxLength: 80,
    });

    const passField = makePasswordField('Password (min 6 chars)', isSignup ? 'new-password' : 'current-password');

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
                  phone: phoneInput.value.trim(),
                  full_name: fullNameInput.value.trim(),
                  username: signupUsernameInput.value.trim(),
                  password: passField.input.value,
                  recovery_question: recoveryQuestionInput.value.trim(),
                  recovery_answer: recoveryAnswerInput.value.trim(),
                })
              : await api.post('/api/auth/login', {
                  identifier: loginIdentifierInput.value.trim(),
                  password: passField.input.value,
                });

            if (isSignup && res.backup_recovery_key) {
              signupResultPending = res;
              renderBackupSavedCard(res);
              return;
            }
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
            h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Mobile Number (for SMS OTP)'), phoneInput),
            h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Full Name'), fullNameInput),
            h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Username'), signupUsernameInput),
          ]
        : h(
            'div',
            { className: 'field-group' },
            h('label', { className: 'field-label' }, 'Email, Mobile Number, or Username'),
            loginIdentifierInput
          ),
      h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Password'), passField.wrap),
      isSignup
        ? h(
            'details',
            { style: { marginBottom: '12px', fontSize: '12.5px', color: 'var(--text-secondary)' } },
            h('summary', { style: { cursor: 'pointer', marginBottom: '8px' } }, 'Optional: Add Password Recovery Question'),
            h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Security Question'), recoveryQuestionInput),
            h('div', { className: 'field-group' }, h('label', { className: 'field-label' }, 'Secret Answer'), recoveryAnswerInput)
          )
        : null,
      submitBtn,
      !isSignup
        ? h(
            'div',
            { style: { textAlign: 'center', marginTop: '12px' } },
            h(
              'button',
              {
                type: 'button',
                style: {
                  background: 'none',
                  border: 'none',
                  color: 'var(--accent-primary)',
                  fontSize: '13px',
                  fontWeight: '600',
                  cursor: 'pointer',
                  padding: '4px 8px',
                },
                onClick: () => {
                  forgotIdentifier = loginIdentifierInput.value.trim();
                  forgotLookup = null;
                  otpMessage = '';
                  mode = 'forgot';
                  renderForm();
                },
              },
              'Forgot password?'
            )
          )
        : null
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
          isSignup ? 'Already have an account? Log in' : 'New to PixGram? Sign up with Email'
        )
      )
    );

    container.appendChild(card);
  }

  renderForm();
  return container;
}
