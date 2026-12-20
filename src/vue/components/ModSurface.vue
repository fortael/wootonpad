<template>
  <div ref="rootRef" class="mod-site" :class="`mod-site--${component}`">
    <ModNode v-if="tree" :node="tree" />
    <div v-else-if="error && component === 'Pane'" class="mod-note">{{ error }}</div>
  </div>
</template>

<script setup>
// One site a mod draws into: a pane's body or the band above the composer.
// Asks the CLI for the site's tree (`ui_render`), and asks again whenever the
// CLI says something it drew has changed (`ui_invalidate`) or the room it has
// changed. See mod-surface.js for the protocol, ModNode.vue for the drawing.
import { ref, watch, provide, onMounted, onBeforeUnmount, computed } from 'vue';
import ModNode from './ModNode.vue';
import {
  modState, invalidates, renderBody, renderSite,
  pressElement, inputElement, selectElement,
} from '../mod-surface.js';

const props = defineProps({
  sessionId: { type: String, required: true },
  component: { type: String, required: true },     // 'Pane' | 'AbovePrompt'
  instanceId: { type: String, required: true },    // the pane's id, or 'above-prompt'
  title: { type: String, default: '' },
  isWorking: { type: Boolean, default: false },
});

const emit = defineEmits(['hooked']);

const rootRef = ref(null);
const tree = ref(null);
const error = ref('');
const cells = ref({ columns: 40, rows: 24 });

// The size a hook lays out to, in cells of the pane's own text.
function measure() {
  const el = rootRef.value;
  if (!el) return;
  const style = getComputedStyle(el);
  const font = parseFloat(style.fontSize) || 13;
  const columns = Math.max(10, Math.floor(el.clientWidth / (font * 0.6)));
  const rows = Math.max(4, Math.floor((el.parentElement?.clientHeight || 400) / (font * 1.45)));
  if (columns !== cells.value.columns || rows !== cells.value.rows) cells.value = { columns, rows };
}

function siteProps() {
  const { columns, rows } = cells.value;
  const scroll = { offset: 0, bodyRows: rows };
  if (props.component === 'Pane') {
    return { title: props.title, isFocused: false, bodyColumns: columns, placement: 'dock', scroll, view: {} };
  }
  return { hasSurvey: false, isWorking: props.isWorking, maxRows: rows, bodyColumns: columns, scroll, view: {} };
}

function body() {
  const { columns, rows } = cells.value;
  return renderBody(props.component, props.instanceId, siteProps(), { columns, rows, isFullscreen: true });
}

let seq = 0;
let hooked = true;

function take(answer) {
  if (!answer) return;
  tree.value = answer.tree?.type === 'engine' ? null : answer.tree;
  hooked = answer.hooked !== false;
  emit('hooked', hooked && !!tree.value);
}

async function draw() {
  if (!props.sessionId) return;
  const mine = ++seq;
  try {
    const answer = await renderSite(props.sessionId, body());
    if (mine !== seq) return;
    error.value = '';
    take(answer);
  } catch (err) {
    if (mine !== seq) return;
    // Kept as the last good tree: a refusal mid-session (the CLI restarting a
    // turn, a mod reloading) should not blank a pane that was fine.
    if (!tree.value) error.value = `The mod could not draw: ${err.message}`;
  }
}

function pressOf(node) {
  return node.press || node.props?.press || null;
}

provide('modActions', {
  async press(node, href) {
    const press = pressOf(node);
    if (!press) return;
    try {
      // The site's own ui_render body, so the answer can carry the redraw.
      const { subtype: _ignored, ...render } = body();
      const res = await pressElement(props.sessionId, press, node.props?.key, render, href);
      if (res?.drawn) take(res.drawn);
      else draw();
    } catch { draw(); }
  },
  async input(node, kind, value) {
    const press = pressOf(node);
    if (!press) return;
    try {
      const res = await inputElement(props.sessionId, press, {
        key: node.props?.key, component: props.component, instanceId: props.instanceId, kind, value,
      });
      if (res?.handled === false) draw();
    } catch { draw(); }
  },
  async select(node, value) {
    const press = pressOf(node);
    if (!press) return;
    try {
      const res = await selectElement(props.sessionId, press, {
        key: node.props?.key, component: props.component, instanceId: props.instanceId, value,
      });
      if (res?.handled === false) draw();
    } catch { draw(); }
  },
  openLink(href) {
    if (href) window.api?.openExternal?.(href);
  },
});

const invalidated = computed(() => modState(props.sessionId)?.invalidated);
watch(invalidated, (inv) => {
  // A site no mod hooks stays quiet until something says it might now.
  if (inv && (invalidates(inv, props.component, props.instanceId) || !hooked)) draw();
});
watch(() => [props.sessionId, props.instanceId], () => { tree.value = null; hooked = true; draw(); });
watch(cells, draw);
watch(() => props.isWorking, () => { if (props.component === 'AbovePrompt' && hooked) draw(); });

let observer = null;
let measureTimer = 0;
onMounted(() => {
  measure();
  draw();
  observer = new ResizeObserver(() => {
    clearTimeout(measureTimer);
    measureTimer = setTimeout(measure, 120);
  });
  if (rootRef.value) observer.observe(rootRef.value);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  clearTimeout(measureTimer);
  seq++;
});
</script>
