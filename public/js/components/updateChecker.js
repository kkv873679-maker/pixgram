import { api } from '../api.js';
import { resolveUrl } from '../config.js';
import { icons } from '../icons.js';
import { store } from '../state.js';
import { h, showToast } from '../utils.js';

const WEB_VER_KEY = 'pg_installed_web_version';
const SNOOZE_KEY = 'pg_update_snoozed_ver';

function detectClientVersionInfo() {
  const isNativeApk = Boolean(window.PixGramNative);
  if (isNativeApk) {
    if (typeof window.PixGramNative.getAppInfo === 'function') {
      try {
        const info = JSON.parse(window.PixGramNative.getAppInfo());
        return {
          mode: 'apk',
          version: String(info.version || '5'),
          versionCode: Number(info.versionCode || (info.version === '5.0.05' ? 12 : info.version === '5.0.04' ? 11 : info.version === '5.0.03' ? 10 : info.version === '5.0.02' ? 9 : info.version === '5.0.01' ? 8 : 7)),
        };
      } catch {
        // fallback below
      }
    }
    return { mode: 'apk', version: '5', versionCode: 7 };
  }

  let webVer = localStorage.getItem(WEB_VER_KEY);
  if (!webVer && (localStorage.getItem('pg_theme') || store.user)) {
    webVer = '5';
  }
  return { mode: 'web', version: webVer || null, versionCode: 0 };
}

export async function checkAppUpdate({ force = false } = {}) {
  try {
    const info = await api.get('/api/app-version');
    const latestVer = String(info.version || '5.0.05');
    const latestCode = Number(info.apk_version_code || 12);
    const client = detectClientVersionInfo();

    let needsUpdate = false;
    let fromVer = client.version || '5';

    if (client.mode === 'apk') {
      needsUpdate = client.versionCode < latestCode || client.version !== info.apk_version;
    } else {
      if (!client.version) {
        localStorage.setItem(WEB_VER_KEY, latestVer);
        if (!force) return;
        fromVer = latestVer;
      } else if (client.version !== latestVer) {
        needsUpdate = true;
      }
    }

    if (!force && !needsUpdate) return;
    if (!force && sessionStorage.getItem(SNOOZE_KEY) === latestVer) return;

    showUpdatePopup({
      mode: client.mode,
      fromVersion: fromVer,
      toVersion: latestVer,
      upToDate: !needsUpdate,
      info,
    });
  } catch {
    if (force) {
      showToast('Could not check updates right now', true);
    }
  }
}

function showUpdatePopup({ mode, fromVersion, toVersion, upToDate, info }) {
  const existing = document.getElementById('pg-update-backdrop');
  if (existing) existing.remove();

  function closePopup(snooze = true) {
    if (snooze && !upToDate) {
      sessionStorage.setItem(SNOOZE_KEY, toVersion);
    }
    backdrop.remove();
  }

  const changelogItems = Array.isArray(info.changelog) ? info.changelog : [];
  const listEl = changelogItems.length
    ? h(
        'ul',
        { className: 'update-changelog-list' },
        ...changelogItems.map((line) => h('li', {}, line))
      )
    : null;

  const directExternalUrl =
    info.external_download_url ||
    `https://github.com/kkv873679-maker/pixgram/releases/latest/download/${info.apk_filename || `PixGram-v${toVersion}.apk`}`;
  const directWebApkUrl = resolveUrl(info.download_url || `/PixGram-v${toVersion}.apk`);

  const primaryBtn = h(
    'button',
    {
      type: 'button',
      className: 'btn btn-primary btn-full',
      onClick: async () => {
        if (upToDate) {
          closePopup(false);
          return;
        }
        primaryBtn.disabled = true;
        primaryBtn.textContent = mode === 'apk' ? 'Opening Download...' : 'Updating App...';

        if (mode === 'apk') {
          if (typeof window.PixGramNative?.openExternalUrl === 'function') {
            window.PixGramNative.openExternalUrl(directExternalUrl);
          } else {
            window.location.href = directExternalUrl;
          }
          setTimeout(() => {
            primaryBtn.disabled = false;
            primaryBtn.textContent = `Update to v${toVersion}`;
          }, 2500);
          return;
        }

        localStorage.setItem(WEB_VER_KEY, toVersion);
        try {
          if ('serviceWorker' in navigator) {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((r) => r.update().catch(() => {})));
          }
          if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(keys.map((k) => caches.delete(k)));
          }
        } catch {
          // ignore cache cleanup error
        }
        window.location.href = `${window.location.origin}/?v=${encodeURIComponent(toVersion)}`;
      },
    },
    upToDate
      ? `PixGram v${toVersion} Up to Date ✓`
      : mode === 'apk'
      ? `Update Direct (${fromVersion} → ${toVersion})`
      : `Update Now (${fromVersion} → ${toVersion})`
  );

  const panel = h(
    'div',
    {
      className: 'modal-panel',
      style: { maxWidth: '420px' },
      onClick: (e) => e.stopPropagation(),
    },
    h(
      'div',
      { className: 'modal-header' },
      h('span', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, icons.sparkles(18), upToDate ? 'App Version' : 'New Update Available'),
      h('button', { type: 'button', className: 'icon-btn', onClick: () => closePopup(true) }, icons.close(20))
    ),
    h(
      'div',
      { className: 'modal-body' },
      h(
        'div',
        { className: 'update-ver-banner' },
        upToDate
          ? h('strong', {}, `Version ${toVersion} installed ✓`)
          : h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'center' } },
              h('span', { className: 'user-row-sub', style: { fontSize: '12px' } }, 'Version updating'),
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: '10px', fontWeight: 800, fontSize: '17px' } },
                h('span', { className: 'update-ver-old' }, `v${fromVersion}`),
                h('span', {}, '→'),
                h('span', { className: 'update-ver-new' }, `v${toVersion}`)
              )
            )
      ),
      listEl,
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '14px' } },
        primaryBtn,
        mode === 'web'
          ? h(
              'a',
              {
                href: directWebApkUrl,
                download: info.apk_filename || `PixGram-v${toVersion}.apk`,
                className: 'btn btn-secondary btn-full',
              },
              icons.download(16),
              `Download Android APK (v${toVersion} • ${info.apk_size || '110 MB'})`
            )
          : null,
        !upToDate
          ? h(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-full',
                onClick: () => closePopup(true),
              },
              'Later'
            )
          : null
      )
    )
  );

  const backdrop = h(
    'div',
    {
      id: 'pg-update-backdrop',
      className: 'modal-backdrop',
      style: { zIndex: 160 },
      onClick: () => closePopup(true),
    },
    panel
  );

  document.body.appendChild(backdrop);
}
