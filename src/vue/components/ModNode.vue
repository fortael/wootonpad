<script>
// One node of a mod's drawing — see mod-surface.js. The tree is plain data the
// CLI already validated against the desktop surface's element table: Box,
// Text, div/span/b, Button, Input, Select, Link, Code, Markdown, Svg, Client,
// and `engine` (the engine's own drawing, which for a pane or band is nothing).
//
// Sizes arrive in character cells: a column is a `ch`, a row one line of the
// pane's text. Handlers do not cross the wire; a Button carries `press`
// (plugin + handle) and the site that drew it sends that back — `inject`ed as
// `modActions` from ModSurface.vue.
import { h, inject, ref, watch, defineComponent } from 'vue';
import { renderJsonlText } from '../message-render.js';
import { boxStyle, textStyle, svgBoxStyle } from '../mod-style.js';

function svgUrl(source) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
}

/**
 * A field keeps what the person types: the tree's `value` is what the mod last
 * drew, and a redraw mid-word must not take the caret back to it.
 */
const ModInput = defineComponent({
  props: { node: Object },
  setup(props) {
    const actions = inject('modActions');
    const text = ref(props.node.props?.value ?? '');
    const focused = ref(false);
    watch(() => props.node.props?.value, (v) => { if (!focused.value) text.value = v ?? ''; });
    return () => {
      const p = props.node.props || {};
      const multi = (p.rows || 1) > 1;
      const field = h(multi ? 'textarea' : 'input', {
        class: 'mod-input__field',
        value: text.value,
        placeholder: p.placeholder || '',
        rows: multi ? p.rows : undefined,
        autofocus: p.autoFocus || undefined,
        onFocus: () => { focused.value = true; },
        onBlur: () => { focused.value = false; },
        onInput: (e) => {
          text.value = e.target.value;
          actions.input(props.node, 'change', text.value);
        },
        onKeydown: (e) => {
          if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
          e.preventDefault();
          actions.input(props.node, 'submit', text.value);
        },
      });
      return h('label', { class: 'mod-input' }, [
        p.label ? h('span', { class: 'mod-input__label' }, p.label) : null,
        field,
        p.submitLabel ? h('button', {
          type: 'button',
          class: 'mod-btn mod-btn--secondary',
          onClick: () => actions.input(props.node, 'submit', text.value),
        }, p.submitLabel) : null,
      ]);
    };
  },
});

const ModNode = defineComponent({
  name: 'ModNode',
  props: { node: { type: [Object, String, Number], default: null }, inText: Boolean },
  setup(props) {
    const actions = inject('modActions');

    const kids = (node, inText) => (node.children || []).map((c, i) =>
      (typeof c === 'string' || typeof c === 'number')
        ? String(c)
        : h(ModNode, { node: c, inText, key: c?.props?.key ?? i }));

    return () => {
      const node = props.node;
      if (node == null || node === false) return null;
      if (typeof node === 'string' || typeof node === 'number') return String(node);
      const p = node.props || {};

      switch (node.type) {
        case 'Box': {
          // A string straight inside a Box is a Text the engine wraps for it.
          return h('div', { class: 'mod-box', style: boxStyle(p) }, kids(node, false));
        }
        case 'Text':
          return h(props.inText ? 'span' : 'div', { class: 'mod-text', style: textStyle(p) }, kids(node, true));
        case 'div':
        case 'span':
        case 'b':
          return h(node.type, { style: p.style || undefined }, kids(node, node.type !== 'div'));
        case 'Button': {
          const children = node.children?.length ? kids(node, true) : (p.label ?? p.key ?? '');
          return h('button', {
            type: 'button',
            class: [
              'mod-btn',
              p.plain ? 'mod-btn--plain' : `mod-btn--${p.variant || 'secondary'}`,
              { 'is-dim': p.dimColor },
            ],
            title: p.role === 'dismiss' ? (p.label || 'Close') : undefined,
            autofocus: p.autoFocus || undefined,
            onClick: () => actions.press(node),
          }, p.role === 'dismiss' && !node.children?.length ? '×' : children);
        }
        case 'Input':
          return h(ModInput, { node });
        case 'Select':
          return h('label', { class: 'mod-input' }, [
            p.label ? h('span', { class: 'mod-input__label' }, p.label) : null,
            h('select', {
              class: 'mod-input__field',
              value: p.value,
              onChange: (e) => actions.select(node, e.target.value),
            }, (p.options || []).map(o => h('option', { value: o.value, selected: o.value === p.value }, o.label ?? o.value))),
          ]);
        case 'Link': {
          const label = node.children?.length ? kids(node, true) : (p.label || p.href);
          return h('a', {
            class: 'mod-link',
            href: p.href,
            onClick: (e) => { e.preventDefault(); actions.openLink(p.href); },
          }, label);
        }
        case 'Code':
          return h('pre', {
            class: ['mod-code', { 'is-truncated': p.wrap === 'truncate-end' }],
            'data-language': p.language || undefined,
          }, h('code', null, p.source || ''));
        case 'Markdown':
          return h('div', {
            class: ['mod-md', 'jsonl-text', { 'is-dim': p.dimColor }],
            innerHTML: renderJsonlText(p.text || ''),
            onClick: (e) => {
              const a = e.target.closest?.('a');
              if (!a) return;
              e.preventDefault();
              const href = a.getAttribute('href') || '';
              const pressable = node.press && (!p.pressableLinks || p.pressableLinks.includes(href));
              if (pressable) actions.press(node, href);
              else if (/^(https?|file):/i.test(href)) actions.openLink(href);
            },
          });
        case 'Svg': {
          // The box is the mod's `width` × `height`; the markup is scaled into
          // it, whatever size its own <svg> says — as the desktop app draws it.
          // Narrower than the box, it shrinks and keeps its proportions.
          const style = svgBoxStyle(p);
          // Interactive SVG goes into a frame with no permissions at all — SMIL
          // and CSS animate, hover works, scripts do not run.
          if (p.isInteractive) {
            return h('iframe', {
              class: 'mod-svg',
              sandbox: '',
              srcdoc: '<!doctype html><html><head><style>'
                + 'html,body{margin:0;height:100%;background:transparent;overflow:hidden}'
                + 'body>svg{display:block;width:100%;height:100%}'
                + `</style></head><body>${p.source || ''}</body></html>`,
              title: p.alt || '',
              style: { ...style, border: '0' },
            });
          }
          return h('img', { class: 'mod-svg', src: svgUrl(p.source || ''), alt: p.alt || '', style: { ...style, objectFit: 'contain' } });
        }
        case 'Client':
          return h('div', { class: 'mod-note' }, 'This part of the mod runs its own module, which WootonPad cannot draw yet.');
        case 'engine':
          // The engine's own drawing of the site. A pane and the band have none.
          return null;
        default:
          return null;
      }
    };
  },
});

export default ModNode;
</script>
