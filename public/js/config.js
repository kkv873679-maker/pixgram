// Set window.PIXGRAM_API_BASE when pointing an external/APK client to a deployed cloud server.
export const API_BASE = window.PIXGRAM_API_BASE || '';

export function resolveUrl(path) {
  if (!path) return '';
  if (/^https?:\/\//i.test(path) || path.startsWith('blob:') || path.startsWith('data:')) {
    return path;
  }
  return `${API_BASE}${path}`;
}
