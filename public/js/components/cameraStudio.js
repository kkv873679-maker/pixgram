import { icons } from '../icons.js';
import { h, showToast } from '../utils.js';

const BUILTIN_STICKERS = [
  { id: 'fire', label: '🔥 FIRE', bg: '#ff4d2e' },
  { id: 'love', label: '❤️ LOVE', bg: '#ed4956' },
  { id: '100', label: '💯 100%', bg: '#111111' },
  { id: 'desi', label: '🇮🇳 DESI', bg: '#ff9933' },
  { id: 'vlog', label: '🎬 VLOG', bg: '#0095f6' },
  { id: 'new', label: '✨ NEW', bg: '#833ab4' },
  { id: 'music', label: '🎵 VIBE', bg: '#1db954' },
  { id: 'star', label: '⭐ TOP', bg: '#f59e0b' },
];

const BRUSH_COLORS = ['#ffffff', '#000000', '#ed4956', '#f59e0b', '#1ed760', '#0095f6', '#c026d3'];

export function openCameraCaptureModal({ allowVideo = true, onCaptured } = {}) {
  let facingMode = 'environment';
  let captureMode = 'photo'; // 'photo' | 'video'
  let flashOn = false;
  let stream = null;
  let recorder = null;
  let chunks = [];
  let recTimer = null;
  let recSec = 0;

  const videoEl = h('video', {
    autoplay: true,
    muted: true,
    playsInline: true,
    style: { width: '100%', height: '100%', objectFit: 'cover' },
  });
  const timerBadge = h(
    'span',
    {
      className: 'badge-pill',
      style: { display: 'none', background: '#ed4956', color: '#fff', border: 'none' },
    },
    '● 0:00'
  );
  const flashOverlay = h('div', {
    style: {
      position: 'absolute',
      inset: 0,
      background: '#fff',
      opacity: 0,
      pointerEvents: 'none',
      transition: 'opacity 0.15s ease',
      zIndex: 8,
    },
  });

  function stopCamera() {
    if (recTimer) {
      clearInterval(recTimer);
      recTimer = null;
    }
    if (recorder && recorder.state === 'recording') {
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
  }

  function closeCamera() {
    stopCamera();
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  }

  function onKey(e) {
    if (e.key === 'Escape') closeCamera();
  }
  document.addEventListener('keydown', onKey);

  async function startCamera() {
    stopCamera();
    if (!navigator.mediaDevices?.getUserMedia) {
      showToast('Camera unavailable in this browser — pick a file instead', true);
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode },
        audio: captureMode === 'video',
      });
      videoEl.srcObject = stream;
      videoEl.style.transform = facingMode === 'user' ? 'scaleX(-1)' : 'none';
      await videoEl.play().catch(() => {});
    } catch (err) {
      showToast(err.message || 'Camera permission denied', true);
    }
  }

  async function takePhoto() {
    if (!videoEl.videoWidth) return;
    if (flashOn) {
      flashOverlay.style.opacity = '0.9';
      await new Promise((r) => setTimeout(r, 140));
    }
    const canvas = document.createElement('canvas');
    canvas.width = videoEl.videoWidth;
    canvas.height = videoEl.videoHeight;
    const ctx = canvas.getContext('2d');
    if (facingMode === 'user') {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    flashOverlay.style.opacity = '0';

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) return;
    const file = new File([blob], `camera_${Date.now()}.jpg`, { type: 'image/jpeg' });
    closeCamera();
    if (onCaptured) onCaptured(file);
  }

  function toggleRecord() {
    if (recorder && recorder.state === 'recording') {
      recorder.stop();
      return;
    }
    if (!stream || !window.MediaRecorder) {
      showToast('Video recording unsupported on this browser', true);
      return;
    }
    chunks = [];
    try {
      recorder = new MediaRecorder(stream);
    } catch {
      recorder = new MediaRecorder(stream);
    }
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data);
    };
    recorder.onstop = () => {
      if (recTimer) {
        clearInterval(recTimer);
        recTimer = null;
      }
      timerBadge.style.display = 'none';
      const mime = recorder.mimeType || 'video/webm';
      const blob = new Blob(chunks, { type: mime });
      const ext = mime.includes('mp4') ? '.mp4' : '.webm';
      const file = new File([blob], `reel_cam_${Date.now()}${ext}`, { type: mime.split(';')[0] });
      closeCamera();
      if (onCaptured) onCaptured(file);
    };
    recSec = 0;
    timerBadge.textContent = '● 0:00';
    timerBadge.style.display = 'inline-block';
    shutterBtn.classList.add('recording');
    recorder.start();
    recTimer = setInterval(() => {
      recSec += 1;
      const s = recSec < 10 ? `0${recSec}` : String(recSec);
      timerBadge.textContent = `● 0:${s}`;
      if (recSec >= 30 && recorder?.state === 'recording') {
        recorder.stop();
      }
    }, 1000);
  }

  const shutterBtn = h('button', {
    type: 'button',
    className: 'camera-shutter-btn',
    ariaLabel: 'Capture',
    onClick: () => {
      if (captureMode === 'video') toggleRecord();
      else takePhoto();
    },
  });

  const flashBtn = h(
    'button',
    {
      type: 'button',
      className: 'preview-music-btn',
      style: { position: 'static' },
      onClick: () => {
        flashOn = !flashOn;
        flashBtn.textContent = flashOn ? '⚡ Flash ON' : '⚡ Flash OFF';
      },
    },
    '⚡ Flash OFF'
  );

  const modeTabs = allowVideo
    ? h(
        'div',
        { style: { display: 'flex', gap: '8px', justifyContent: 'center', marginBottom: '10px' } },
        h(
          'button',
          {
            type: 'button',
            className: `pill-tab${captureMode === 'photo' ? ' active' : ''}`,
            onClick: () => {
              captureMode = 'photo';
              shutterBtn.classList.remove('video-mode');
              startCamera();
              modeTabs.children[0].classList.add('active');
              modeTabs.children[1].classList.remove('active');
            },
          },
          'Photo'
        ),
        h(
          'button',
          {
            type: 'button',
            className: `pill-tab${captureMode === 'video' ? ' active' : ''}`,
            onClick: () => {
              captureMode = 'video';
              shutterBtn.classList.add('video-mode');
              startCamera();
              modeTabs.children[1].classList.add('active');
              modeTabs.children[0].classList.remove('active');
            },
          },
          'Video Reel'
        )
      )
    : null;

  const panel = h(
    'div',
    {
      className: 'modal-panel',
      style: { background: '#000', color: '#fff', maxWidth: '480px' },
      onClick: (e) => e.stopPropagation(),
    },
    h(
      'div',
      { className: 'modal-header', style: { borderColor: 'rgba(255,255,255,0.12)' } },
      flashBtn,
      timerBadge,
      h(
        'button',
        { type: 'button', className: 'icon-btn', style: { color: '#fff' }, onClick: closeCamera },
        icons.close(22)
      )
    ),
    h(
      'div',
      { style: { position: 'relative', height: '58dvh', background: '#000', overflow: 'hidden' } },
      videoEl,
      flashOverlay
    ),
    h(
      'div',
      { style: { padding: '14px 16px', background: '#0a0a0c' } },
      modeTabs,
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-around' } },
        h('span', { style: { width: '40px' } }),
        shutterBtn,
        h(
          'button',
          {
            type: 'button',
            className: 'icon-btn',
            style: { color: '#fff', background: 'rgba(255,255,255,0.14)', borderRadius: '50%', width: '42px', height: '42px' },
            title: 'Flip Camera',
            onClick: () => {
              facingMode = facingMode === 'environment' ? 'user' : 'environment';
              startCamera();
            },
          },
          icons.cameraFlip(22)
        )
      )
    )
  );

  const backdrop = h(
    'div',
    { className: 'modal-backdrop', style: { zIndex: 135 }, onClick: closeCamera },
    panel
  );
  document.body.appendChild(backdrop);
  startCamera();
}

export async function openPhotoStudioModal({ file, onDone } = {}) {
  if (!file || file.type.startsWith('video/')) {
    showToast('Studio edit works on photos', true);
    return;
  }

  let activeTool = 'tune'; // 'tune' | 'draw' | 'text' | 'stickers'
  let brightness = 100;
  let contrast = 100;
  let saturation = 100;
  let brushColor = BRUSH_COLORS[0];
  let brushSize = 8;
  const strokes = []; // [{ color, size, points: [{ x, y }] }]
  const overlaysText = []; // [{ text, style, color, x, y }] (normalized 0..1)
  const stickers = []; // [{ kind: 'badge'|'img', label, bg, img, x, y, scale }]
  let selectedOverlayImg = null;
  let selectedOverlaySrc = '';
  let apkPacks = null;

  const imgUrl = URL.createObjectURL(file);
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = reject;
    el.src = imgUrl;
  });

  const maxSide = 1080;
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const cw = Math.max(1, Math.round(img.naturalWidth * scale));
  const ch = Math.max(1, Math.round(img.naturalHeight * scale));

  const canvas = h('canvas', {
    width: cw,
    height: ch,
    className: 'studio-canvas',
  });
  const ctx = canvas.getContext('2d');

  if (window.PixGramNative) {
    fetch('/apk-assets/packs.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j) {
          apkPacks = j;
          if (activeTool === 'stickers') renderControls();
        }
      })
      .catch(() => {});
  }

  function redraw() {
    ctx.clearRect(0, 0, cw, ch);
    ctx.save();
    ctx.filter = `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%)`;
    ctx.drawImage(img, 0, 0, cw, ch);
    ctx.restore();

    if (selectedOverlayImg && selectedOverlayImg.complete) {
      ctx.save();
      ctx.globalAlpha = 0.72;
      ctx.drawImage(selectedOverlayImg, 0, 0, cw, ch);
      ctx.restore();
    }

    for (const s of strokes) {
      if (s.points.length < 1) continue;
      ctx.save();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = (s.size / 400) * Math.max(cw, ch);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(s.points[0].x * cw, s.points[0].y * ch);
      for (let i = 1; i < s.points.length; i += 1) {
        ctx.lineTo(s.points[i].x * cw, s.points[i].y * ch);
      }
      if (s.points.length === 1) {
        ctx.lineTo(s.points[0].x * cw + 0.1, s.points[0].y * ch + 0.1);
      }
      ctx.stroke();
      ctx.restore();
    }

    const baseUnit = Math.max(20, Math.round(Math.min(cw, ch) * 0.055));
    for (const st of stickers) {
      const px = st.x * cw;
      const py = st.y * ch;
      if (st.kind === 'img' && st.img?.complete) {
        const sizePx = Math.round(Math.min(cw, ch) * 0.24);
        ctx.drawImage(st.img, px - sizePx / 2, py - sizePx / 2, sizePx, sizePx);
      } else {
        ctx.save();
        ctx.font = `700 ${baseUnit}px system-ui, sans-serif`;
        const w = ctx.measureText(st.label).width + baseUnit * 0.9;
        const hBox = baseUnit * 1.65;
        ctx.fillStyle = st.bg || '#111';
        ctx.beginPath();
        ctx.roundRect(px - w / 2, py - hBox / 2, w, hBox, baseUnit * 0.45);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(st.label, px, py);
        ctx.restore();
      }
    }

    for (const t of overlaysText) {
      const px = t.x * cw;
      const py = t.y * ch;
      const fs = Math.round(baseUnit * 1.15);
      ctx.save();
      ctx.font = `800 ${fs}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (t.style === 'banner') {
        const w = ctx.measureText(t.text).width + fs * 0.8;
        const hBox = fs * 1.45;
        ctx.fillStyle = 'rgba(0,0,0,0.72)';
        ctx.beginPath();
        ctx.roundRect(px - w / 2, py - hBox / 2, w, hBox, 10);
        ctx.fill();
      } else if (t.style === 'neon') {
        ctx.shadowColor = t.color;
        ctx.shadowBlur = 18;
      } else {
        ctx.shadowColor = 'rgba(0,0,0,0.8)';
        ctx.shadowBlur = 8;
      }
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, px, py);
      ctx.restore();
    }
  }

  function normCoords(e) {
    const rect = canvas.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / (rect.width || 1)));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / (rect.height || 1)));
    return { x, y };
  }

  let drawingStroke = null;
  let draggingItem = null;

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    const pt = normCoords(e);
    if (activeTool === 'draw') {
      drawingStroke = { color: brushColor, size: brushSize, points: [pt] };
      strokes.push(drawingStroke);
      redraw();
      return;
    }
    const allDrag = [...overlaysText, ...stickers];
    let best = null;
    let bestDist = 0.14;
    for (const item of allDrag) {
      const d = Math.hypot(item.x - pt.x, item.y - pt.y);
      if (d < bestDist) {
        bestDist = d;
        best = item;
      }
    }
    draggingItem = best;
  });

  canvas.addEventListener('pointermove', (e) => {
    const pt = normCoords(e);
    if (drawingStroke) {
      drawingStroke.points.push(pt);
      redraw();
    } else if (draggingItem) {
      draggingItem.x = pt.x;
      draggingItem.y = pt.y;
      redraw();
    }
  });

  const endPointer = () => {
    drawingStroke = null;
    draggingItem = null;
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);

  const controlsBox = h('div', { style: { padding: '12px 14px' } });

  function closeStudio() {
    URL.revokeObjectURL(imgUrl);
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  }
  function onKey(e) {
    if (e.key === 'Escape') closeStudio();
  }
  document.addEventListener('keydown', onKey);

  function renderControls() {
    controlsBox.innerHTML = '';

    const toolTabs = h(
      'div',
      { className: 'chip-row', style: { paddingBottom: '10px' } },
      ...[
        ['tune', '✨ Tune'],
        ['draw', '🎨 Draw'],
        ['text', 'Aa Text'],
        ['stickers', '🏷️ Stickers'],
      ].map(([id, label]) =>
        h(
          'button',
          {
            type: 'button',
            className: `pill-tab${activeTool === id ? ' active' : ''}`,
            onClick: () => {
              activeTool = id;
              renderControls();
            },
          },
          label
        )
      )
    );
    controlsBox.appendChild(toolTabs);

    if (activeTool === 'tune') {
      const makeSlider = (label, val, min, max, setter) =>
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '6px' } },
          h('span', { style: { width: '78px', fontSize: '12px', fontWeight: 600 } }, label),
          h('input', {
            type: 'range',
            min,
            max,
            value: val,
            style: { flex: 1 },
            onInput: (e) => {
              setter(Number(e.target.value));
              redraw();
            },
          })
        );
      controlsBox.append(
        makeSlider('Brightness', brightness, 60, 145, (v) => { brightness = v; }),
        makeSlider('Contrast', contrast, 70, 145, (v) => { contrast = v; }),
        makeSlider('Color', saturation, 0, 190, (v) => { saturation = v; })
      );
    } else if (activeTool === 'draw') {
      controlsBox.append(
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' } },
          ...BRUSH_COLORS.map((col) =>
            h('button', {
              type: 'button',
              className: `studio-swatch${brushColor === col ? ' active' : ''}`,
              style: { background: col },
              onClick: () => {
                brushColor = col;
                renderControls();
              },
            })
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              onClick: () => {
                strokes.pop();
                redraw();
              },
            },
            'Undo'
          )
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
          h('span', { style: { fontSize: '12px', fontWeight: 600 } }, 'Brush Size'),
          h('input', {
            type: 'range',
            min: 3,
            max: 24,
            value: brushSize,
            style: { flex: 1 },
            onInput: (e) => { brushSize = Number(e.target.value); },
          })
        )
      );
    } else if (activeTool === 'text') {
      let textStyle = 'classic';
      const txtInput = h('input', {
        type: 'text',
        className: 'input',
        placeholder: 'Type text overlay (drag on photo)...',
        maxLength: 60,
        style: { flex: 1 },
      });
      controlsBox.append(
        h(
          'div',
          { style: { display: 'flex', gap: '8px', marginBottom: '8px' } },
          txtInput,
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              onClick: () => {
                const v = txtInput.value.trim();
                if (!v) return;
                overlaysText.push({
                  text: v,
                  style: textStyle,
                  color: brushColor,
                  x: 0.5,
                  y: 0.48,
                });
                txtInput.value = '';
                redraw();
              },
            },
            'Add'
          )
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
          ...['classic', 'banner', 'neon'].map((st) =>
            h(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-sm',
                onClick: () => {
                  textStyle = st;
                  showToast(`Text style: ${st}`);
                },
              },
              st
            )
          ),
          ...BRUSH_COLORS.slice(0, 5).map((col) =>
            h('button', {
              type: 'button',
              className: `studio-swatch${brushColor === col ? ' active' : ''}`,
              style: { background: col },
              onClick: () => {
                brushColor = col;
                renderControls();
              },
            })
          )
        )
      );
    } else {
      const stickerChips = h('div', { className: 'chip-row' });
      for (const s of BUILTIN_STICKERS) {
        stickerChips.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: 'pill-tab',
              style: { flexShrink: 0 },
              onClick: () => {
                stickers.push({ kind: 'badge', label: s.label, bg: s.bg, x: 0.5, y: 0.5 });
                redraw();
              },
            },
            s.label
          )
        );
      }
      if (apkPacks?.stickers?.length) {
        for (const s of apkPacks.stickers.slice(0, 12)) {
          stickerChips.appendChild(
            h(
              'button',
              {
                type: 'button',
                className: 'pill-tab',
                style: { padding: '4px 8px', flexShrink: 0 },
                onClick: () => {
                  const im = new Image();
                  im.onload = () => redraw();
                  im.src = s.url;
                  stickers.push({ kind: 'img', img: im, x: 0.5, y: 0.5 });
                },
              },
              h('img', { src: s.url, alt: s.name, style: { width: '24px', height: '24px', objectFit: 'contain' } })
            )
          );
        }
      }
      controlsBox.appendChild(stickerChips);
      if (apkPacks?.overlays?.length) {
        const ovRow = h('div', { className: 'chip-row', style: { marginTop: '6px' } });
        ovRow.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: `pill-tab${!selectedOverlaySrc ? ' active' : ''}`,
              style: { flexShrink: 0 },
              onClick: () => {
                selectedOverlayImg = null;
                selectedOverlaySrc = '';
                redraw();
                renderControls();
              },
            },
            'No Frame'
          )
        );
        for (const ov of apkPacks.overlays.slice(0, 8)) {
          ovRow.appendChild(
            h(
              'button',
              {
                type: 'button',
                className: `pill-tab${selectedOverlaySrc === ov.url ? ' active' : ''}`,
                style: { flexShrink: 0 },
                onClick: () => {
                  const im = new Image();
                  im.onload = () => redraw();
                  im.src = ov.url;
                  selectedOverlayImg = im;
                  selectedOverlaySrc = ov.url;
                  renderControls();
                },
              },
              ov.name
            )
          );
        }
        controlsBox.appendChild(ovRow);
      }
    }
  }

  const panel = h(
    'div',
    {
      className: 'modal-panel',
      style: { maxWidth: '540px' },
      onClick: (e) => e.stopPropagation(),
    },
    h(
      'div',
      { className: 'modal-header' },
      h('span', {}, 'Studio Editor'),
      h(
        'div',
        { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            onClick: async () => {
              redraw();
              const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
              if (!blob) return;
              const outFile = new File([blob], 'studio_edit.jpg', { type: 'image/jpeg' });
              closeStudio();
              if (onDone) onDone(outFile);
            },
          },
          'Done ✓'
        ),
        h(
          'button',
          { type: 'button', className: 'icon-btn', onClick: closeStudio },
          icons.close(20)
        )
      )
    ),
    h('div', { className: 'studio-canvas-wrap' }, canvas),
    controlsBox
  );

  const backdrop = h(
    'div',
    { className: 'modal-backdrop', style: { zIndex: 138 }, onClick: closeStudio },
    panel
  );
  document.body.appendChild(backdrop);
  redraw();
  renderControls();
}
