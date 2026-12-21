// --- Accent color ---
//
// One color on <html>, `--accent-base`; style.css and theme-light.css make
// every shade from it. Without it they fall back to the app's own orange.
//
// The choice is a global setting (`accentColor`). It is kept in localStorage
// too, so the first frame is already in it: this script runs before the
// interface is built, the settings are read after.

(() => {
  const ACCENT_DEFAULT = '#f2884b';

  const ACCENT_COLORS = [
    { name: 'Orange', value: ACCENT_DEFAULT },
    { name: 'Red', value: '#f0716b' },
    { name: 'Pink', value: '#ec6fae' },
    { name: 'Purple', value: '#b182f0' },
    { name: 'Indigo', value: '#8b93f8' },
    { name: 'Blue', value: '#5b9dff' },
    { name: 'Teal', value: '#2fb8b0' },
    { name: 'Green', value: '#3dbd84' },
    { name: 'Amber', value: '#e0a526' },
    { name: 'Graphite', value: '#9a9dab' },
  ];

  /** A `#rrggbb` as it is kept, or the default for anything else. */
  function normalizeAccent(value) {
    const color = String(value || '').trim().toLowerCase();
    return /^#[0-9a-f]{6}$/.test(color) ? color : ACCENT_DEFAULT;
  }

  function applyAccent(value) {
    const color = normalizeAccent(value);
    const { style } = document.documentElement;
    if (color === ACCENT_DEFAULT) style.removeProperty('--accent-base');
    else style.setProperty('--accent-base', color);
    return color;
  }

  window.ACCENT_DEFAULT = ACCENT_DEFAULT;
  window.ACCENT_COLORS = ACCENT_COLORS;
  window._normalizeAccent = normalizeAccent;
  /** Shown, not kept: what Settings does while a color is being tried. */
  window._previewAccent = applyAccent;
  window._applyAccent = (value) => { localStorage.setItem('accentColor', applyAccent(value)); };

  applyAccent(localStorage.getItem('accentColor'));
})();
