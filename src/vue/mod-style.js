// How a mod's drawing maps onto CSS — see ModNode.vue, which draws with it.
//
// A mod lays out in character cells, as Ink does: a column is a `ch`, a row is
// one line of the site's text (`--mod-row`, set in css/mods.css). Colours come
// as the CLI's theme keys, Ink's names, or CSS colours; anything else is not a
// colour and never reaches a style.

const ROW = 'var(--mod-row, 1.45em)';
const STEPS = { xs: '2px', sm: '4px', md: '8px', lg: '12px', xl: '16px' };

// The CLI's theme keys, onto this app's palette.
const THEME = {
  text: 'var(--text-primary)',
  inverseText: 'var(--surface-app)',
  inactive: 'var(--text-tertiary)',
  subtle: 'var(--text-tertiary)',
  suggestion: 'var(--status-info)',
  remember: 'var(--status-info)',
  success: 'var(--status-running)',
  error: 'var(--status-danger)',
  warning: 'var(--status-warning)',
  merged: '#a371f7',
  claude: '#d97757',
  permission: 'var(--status-info)',
  planMode: '#48968c',
  autoAccept: '#a371f7',
  promptBorder: 'var(--border-default)',
  bashBorder: '#fd5db1',
  ide: '#4782c8',
  diffAdded: 'rgba(63, 185, 80, 0.25)',
  diffRemoved: 'rgba(248, 81, 73, 0.25)',
  diffAddedDimmed: 'rgba(63, 185, 80, 0.12)',
  diffRemovedDimmed: 'rgba(248, 81, 73, 0.12)',
  diffAddedWord: 'rgba(63, 185, 80, 0.45)',
  diffRemovedWord: 'rgba(248, 81, 73, 0.45)',
};

// Ink's named colours (and their `ansi:` spelling) — what a mod written for the
// terminal first reaches for.
const ANSI = {
  black: '#4d4d4d', red: '#f85149', green: '#3fb950', yellow: '#d29922',
  blue: '#58a6ff', magenta: '#bc8cff', cyan: '#39c5cf', white: '#e6edf3',
  gray: '#8b949e', grey: '#8b949e',
  blackBright: '#6e7681', redBright: '#ff7b72', greenBright: '#56d364',
  yellowBright: '#e3b341', blueBright: '#79c0ff', magentaBright: '#d2a8ff',
  cyanBright: '#56d4dd', whiteBright: '#ffffff',
};

export function cssColor(value) {
  if (value == null || value === '') return undefined;
  const v = String(value);
  if (THEME[v]) return THEME[v];
  const name = v.replace(/^ansi:/, '');
  if (ANSI[name]) return ANSI[name];
  if (v === 'transparent') return v;
  // Hex, rgb()/hsl(), a CSS name. Anything with a `;`, a url or braces is not
  // a colour and does not reach a style.
  if (/^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla)\([\d\s.,%/]+\)|[a-z]+)$/i.test(v)) return v;
  return undefined;
}

/** A spacing value: cells along `axis`, or a named step. */
export function space(value, axis) {
  if (value == null) return undefined;
  if (typeof value === 'string') return STEPS[value];
  if (!Number.isFinite(value)) return undefined;
  return axis === 'x' ? `${value}ch` : `calc(${value} * ${ROW})`;
}

/** A size: cells along `axis`, or a percentage as written. */
function size(value, axis) {
  if (value == null) return undefined;
  if (typeof value === 'string') return /^\d+(\.\d+)?%$/.test(value) ? value : undefined;
  return space(value, axis);
}

const BORDERS = {
  double: '3px double', bold: '2px solid', dashed: '1px dashed',
  arrow: '1px solid', classic: '1px solid', single: '1px solid',
  round: '1px solid', singleDouble: '1px solid', doubleSingle: '1px solid',
  quote: '0',
};

export function boxStyle(p = {}) {
  const s = { display: p.display === 'none' ? 'none' : 'flex' };
  const column = !p.flexDirection || p.flexDirection.startsWith('column');
  s.flexDirection = p.flexDirection || 'column';
  if (p.flexGrow != null) s.flexGrow = p.flexGrow;
  if (p.flexShrink != null) s.flexShrink = p.flexShrink;
  if (p.flexWrap) s.flexWrap = p.flexWrap;
  if (p.alignItems) s.alignItems = p.alignItems;
  if (p.alignSelf) s.alignSelf = p.alignSelf;
  if (p.justifyContent) s.justifyContent = p.justifyContent;
  // `gap` runs along the main axis in Ink; `rowGap`/`columnGap` say which.
  if (p.gap != null) s.gap = space(p.gap, column ? 'y' : 'x');
  if (p.rowGap != null) s.rowGap = space(p.rowGap, 'y');
  if (p.columnGap != null) s.columnGap = space(p.columnGap, 'x');
  s.width = size(p.width, 'x');
  s.height = size(p.height, 'y');
  s.minWidth = size(p.minWidth, 'x');
  s.minHeight = size(p.minHeight, 'y');
  for (const side of ['margin', 'padding']) {
    const all = p[side];
    const x = p[`${side}X`] ?? all;
    const y = p[`${side}Y`] ?? all;
    s[`${side}Top`] = space(p[`${side}Top`] ?? y, 'y');
    s[`${side}Bottom`] = space(p[`${side}Bottom`] ?? y, 'y');
    s[`${side}Left`] = space(p[`${side}Left`] ?? x, 'x');
    s[`${side}Right`] = space(p[`${side}Right`] ?? x, 'x');
  }
  if (p.borderStyle && BORDERS[p.borderStyle] !== undefined) {
    const color = cssColor(p.borderColor) || 'var(--border-default)';
    if (p.borderStyle === 'quote') {
      s.borderLeft = `3px solid ${color}`;
      s.paddingLeft = s.paddingLeft || '8px';
    } else {
      s.border = `${BORDERS[p.borderStyle]} ${color}`;
      s.borderRadius = p.borderStyle === 'round' ? '6px' : '2px';
    }
    if (p.borderDimColor) s.opacity = 0.75;
  }
  s.backgroundColor = cssColor(p.backgroundColor);
  if (p.overflow === 'hidden') s.overflow = 'hidden';
  if (p.position === 'absolute') {
    s.position = 'absolute';
    s.top = space(p.top, 'y');
    s.bottom = space(p.bottom, 'y');
    s.left = space(p.left, 'x');
    s.right = space(p.right, 'x');
  } else if (p.position === 'relative') {
    s.position = 'relative';
  }
  return s;
}

const SIZES = {
  caption: { fontSize: '11px' },
  footnote: { fontSize: '12px' },
  body: {},
  heading: { fontSize: '15px', fontWeight: 600 },
  title: { fontSize: '18px', fontWeight: 600 },
};
const WEIGHTS = { regular: 400, medium: 500, semibold: 600, bold: 700 };

export function textStyle(p = {}) {
  const s = { ...(SIZES[p.size] || {}) };
  let color = cssColor(p.color);
  let background = cssColor(p.backgroundColor);
  if (p.inverse) [color, background] = [background || 'var(--surface-app)', color || 'var(--text-primary)'];
  if (color) s.color = color;
  if (background) s.backgroundColor = background;
  if (p.dimColor) s.opacity = 0.6;
  if (p.weight) s.fontWeight = WEIGHTS[p.weight];
  else if (p.bold) s.fontWeight = 600;
  if (p.italic) s.fontStyle = 'italic';
  const lines = [p.underline && 'underline', p.strikethrough && 'line-through'].filter(Boolean);
  if (lines.length) s.textDecoration = lines.join(' ');
  if (p.mono) s.fontFamily = 'var(--font-mono)';
  if (p.tabular) s.fontVariantNumeric = 'tabular-nums';
  if (p.wrap && p.wrap !== 'wrap') {
    s.whiteSpace = 'pre';
    s.overflow = 'hidden';
    s.textOverflow = 'ellipsis';
  }
  if (p.dir) s.direction = p.dir;
  return s;
}

/**
 * The box an `Svg` is drawn in: its `width` × `height` in pixels, never wider
 * than its container, the height following the width when it has to shrink.
 */
export function svgBoxStyle(p = {}) {
  const width = Number(p.width) > 0 ? Number(p.width) : null;
  const height = Number(p.height) > 0 ? Number(p.height) : null;
  const s = { display: 'block', maxWidth: '100%', minWidth: 0, flexShrink: 1 };
  if (width) s.width = `${width}px`;
  if (width && height) {
    s.aspectRatio = `${width} / ${height}`;
    s.height = 'auto';
  } else if (height) {
    s.height = `${height}px`;
  }
  return s;
}
