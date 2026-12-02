const SVG_NS = 'http://www.w3.org/2000/svg';

function svgIcon(pathsMarkup, { size = 24, filled = false, viewBox = '0 0 24 24', className = '' } = {}) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('fill', filled ? 'currentColor' : 'none');
  svg.setAttribute('stroke', filled ? 'none' : 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  if (className) svg.setAttribute('class', className);
  svg.innerHTML = pathsMarkup;
  return svg;
}

export const icons = {
  home: (active = false, size = 24) =>
    svgIcon(
      '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6.5h-5V21H4a1 1 0 0 1-1-1z"/>',
      { size, filled: active }
    ),
  search: (size = 24) =>
    svgIcon('<circle cx="11" cy="11" r="7.5"/><path d="m20 20-4.2-4.2"/>', { size }),
  plusSquare: (size = 24) =>
    svgIcon(
      '<rect x="3" y="3" width="18" height="18" rx="5"/><path d="M12 8v8M8 12h8"/>',
      { size }
    ),
  reels: (active = false, size = 24) =>
    svgIcon(
      active
        ? '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="m10 8.5 6 3.5-6 3.5z" fill="var(--surface)" stroke="none"/>'
        : '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M3 8h18M8 3l3 5M14 3l3 5M10 12.5l5 3-5 3z"/>',
      { size, filled: active }
    ),
  heart: (active = false, size = 24) =>
    svgIcon(
      '<path d="M12 20.5s-7.5-4.7-9.4-9.2C1.2 8 3.4 4.5 7 4.5c2 0 3.7 1.1 5 2.7 1.3-1.6 3-2.7 5-2.7 3.6 0 5.8 3.5 4.4 6.8-1.9 4.5-9.4 9.2-9.4 9.2z"/>',
      { size, filled: active }
    ),
  comment: (size = 24) =>
    svgIcon(
      '<path d="M20.5 11.5a8.5 8.5 0 0 1-12.6 7.4L3 20.5l1.6-4.7A8.5 8.5 0 1 1 20.5 11.5z"/>',
      { size }
    ),
  send: (size = 24) =>
    svgIcon('<path d="M21 3 10 14M21 3l-6.5 18-4.5-7-7-4.5z"/>', { size }),
  bookmark: (active = false, size = 24) =>
    svgIcon('<path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4.5L5 21V4a1 1 0 0 1 1-1z"/>', {
      size,
      filled: active,
    }),
  verified: (size = 14) =>
    svgIcon(
      '<circle cx="12" cy="12" r="10"/><path d="m8.5 12.2 2.3 2.3 4.8-5" stroke="#fff" stroke-width="2.2" fill="none"/>',
      { size, filled: true }
    ),
  sun: (size = 20) =>
    svgIcon(
      '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
      { size }
    ),
  moon: (size = 20) =>
    svgIcon('<path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z"/>', { size }),
  back: (size = 22) => svgIcon('<path d="m15 18-6-6 6-6"/>', { size }),
  chevronLeft: (size = 18) => svgIcon('<path d="m15 18-6-6 6-6"/>', { size }),
  chevronRight: (size = 18) => svgIcon('<path d="m9 18 6-6-6-6"/>', { size }),
  close: (size = 22) => svgIcon('<path d="M18 6 6 18M6 6l12 12"/>', { size }),
  moreHorizontal: (size = 20) =>
    svgIcon(
      '<circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/>',
      { size }
    ),
  carousel: (size = 18) =>
    svgIcon(
      '<rect x="7" y="3" width="14" height="14" rx="2.5" fill="currentColor" stroke="none"/><path d="M4 8v10a2 2 0 0 0 2 2h10" stroke="currentColor" stroke-width="2" fill="none"/>',
      { size }
    ),
  trash: (size = 18) =>
    svgIcon('<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>', { size }),
  volumeOn: (size = 18) =>
    svgIcon('<path d="M11 5 6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12"/>', { size }),
  volumeOff: (size = 18) =>
    svgIcon('<path d="M11 5 6 9H3v6h3l5 4zM22 9l-6 6M16 9l6 6"/>', { size }),
  play: (size = 28) =>
    svgIcon('<path d="m7 4 13 8-13 8z"/>', { size, filled: true }),
  grid: (size = 19) =>
    svgIcon(
      '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>',
      { size }
    ),
  logout: (size = 20) =>
    svgIcon('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>', { size }),
  camera: (size = 34) =>
    svgIcon(
      '<path d="M4 7h3l2-2h6l2 2h3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z"/><circle cx="12" cy="13" r="4"/>',
      { size }
    ),
  image: (size = 22) =>
    svgIcon(
      '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>',
      { size }
    ),
  music: (size = 14) =>
    svgIcon('<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>', { size }),
  eye: (size = 16) =>
    svgIcon('<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.5"/>', { size }),
  edit: (size = 17) =>
    svgIcon('<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>', { size }),
  download: (size = 18) =>
    svgIcon('<path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>', { size }),
  menu: (size = 22) =>
    svgIcon('<path d="M3 6h18M3 12h18M3 18h18"/>', { size }),
  videoCall: (size = 22) =>
    svgIcon(
      '<rect x="2" y="6" width="14" height="12" rx="2.5"/><path d="m16 10 6-3v10l-6-3z"/>',
      { size }
    ),
  videoOff: (size = 22) =>
    svgIcon(
      '<path d="M16 16v1a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2l10 11zM22 7l-6 3.5V13l6 3.5V7zM2 2l20 20"/>',
      { size }
    ),
  phone: (size = 20) =>
    svgIcon(
      '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 2 .7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.2a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/>',
      { size }
    ),
  phoneOff: (size = 22) =>
    svgIcon(
      '<path d="M10.7 13.3a16 16 0 0 0 3.4 2.6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.5 2.8.6a2 2 0 0 1 1.7 2v3a2 2 0 0 1-2.2 2c-3.3-.3-6.5-1.5-9.2-3.4M2 2l20 20M6.4 6.4A19.5 19.5 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 2 .7 2.8a2 2 0 0 1-.4 2.1l-1 1"/>',
      { size }
    ),
  mic: (size = 22) =>
    svgIcon(
      '<rect x="9" y="2" width="6" height="11" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8"/>',
      { size }
    ),
  micOff: (size = 22) =>
    svgIcon(
      '<path d="M9 9v1a3 3 0 0 0 5.1 2.1M15 9V5a3 3 0 0 0-5.9-.7M5 10a7 7 0 0 0 12 4.9M12 17v5M8 22h8M2 2l20 20"/>',
      { size }
    ),
  shield: (size = 20) =>
    svgIcon('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>', { size }),
  lock: (size = 20) =>
    svgIcon('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>', { size }),
  sparkles: (size = 18) =>
    svgIcon(
      '<path d="m12 3 1.8 4.8L18.6 9.6l-4.8 1.8L12 16.2l-1.8-4.8L5.4 9.6l4.8-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z"/>',
      { size }
    ),
  pin: (size = 16) =>
    svgIcon('<path d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V5a1 1 0 0 1 1-1h1V2H7v2h1a1 1 0 0 1 1 1z"/>', { size }),
  archive: (size = 19) =>
    svgIcon('<rect x="2" y="4" width="20" height="5" rx="1"/><path d="M4 9v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9M10 13h4"/>', { size }),
  qr: (size = 19) =>
    svgIcon(
      '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM18 14h3M14 21h7M21 17v4"/>',
      { size }
    ),
  chart: (size = 19) =>
    svgIcon('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>', { size }),
  brush: (size = 18) =>
    svgIcon('<path d="m18 2 4 4-9.5 9.5a2.1 2.1 0 0 1-1 .5l-4 1 1-4c.1-.4.3-.7.5-1zM15 5l4 4"/>', { size }),
  sticker: (size = 18) =>
    svgIcon('<path d="M15.5 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8.5z"/><path d="M14 3v6h6M8 13h.01M16 13h.01M8 16s1.5 2 4 2 4-2 4-2"/>', { size }),
  tagUser: (size = 19) =>
    svgIcon('<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>', { size }),
  star: (filled = false, size = 18) =>
    svgIcon('<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>', { size, filled }),
  block: (size = 18) =>
    svgIcon('<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6 18.4 18.4"/>', { size }),
  reply: (size = 16) =>
    svgIcon('<path d="M9 17 4 12l5-5"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>', { size }),
  palette: (size = 18) =>
    svgIcon('<circle cx="12" cy="12" r="9"/><circle cx="9" cy="10" r="1.2" fill="currentColor"/><circle cx="13" cy="8.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="12" r="1.2" fill="currentColor"/>', { size }),
  group: (size = 19) =>
    svgIcon('<circle cx="9" cy="8" r="3.5"/><path d="M2 20v-2a5 5 0 0 1 10 0v2"/><circle cx="17" cy="9" r="2.8"/><path d="M22 20v-1.5a4 4 0 0 0-4-4"/>', { size }),
  cameraFlip: (size = 20) =>
    svgIcon('<path d="M17 2.1 20 5l-3 2.9"/><path d="M3 12a9 9 0 0 1 15-6.7L20 5"/><path d="M7 21.9 4 19l3-2.9"/><path d="M21 12a9 9 0 0 1-15 6.7L4 19"/>', { size }),
  aiRing: (size = 22) => {
    const span = document.createElement('span');
    span.className = 'ai-ring-icon';
    span.style.width = `${size}px`;
    span.style.height = `${size}px`;
    const core = document.createElement('span');
    core.className = 'ai-ring-core';
    span.appendChild(core);
    return span;
  },
};
