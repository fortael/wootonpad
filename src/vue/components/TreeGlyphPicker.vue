<template>
  <!-- The glyph beside a tree's label, wherever the label is edited. A press
       leaves the focus where it was: the label's field saves and goes when it
       loses it. -->
  <button
    ref="buttonRef"
    type="button"
    class="sbx-glyphbtn"
    data-tooltip="Icon and color"
    aria-label="Icon and color of this working tree"
    aria-haspopup="dialog"
    :aria-expanded="open"
    @mousedown.prevent.stop
    @click.stop="toggle"
  ><TreeGlyph :project="shown" :size="14" /></button>

  <!-- Teleported: the lists clip what hangs over their edge. -->
  <Teleport to="body">
    <div
      v-if="open"
      ref="panelRef"
      class="sbx-smenu sbx-glyphs"
      :style="pos"
      role="dialog"
      aria-label="Icon and color"
      @mousedown.prevent.stop
      @click.stop
    >
      <div class="sbx-glyphs__colors">
        <button
          v-for="c in ['', ...TREE_COLORS]"
          :key="c"
          type="button"
          class="sbx-glyphs__color"
          :class="[c && `sbx-glyph--${c}`, { 'is-on': c === glyph.color }]"
          :aria-label="c || 'No color'"
          :aria-pressed="c === glyph.color"
          :title="c || 'No color'"
          @click="save({ color: c })"
        ></button>
      </div>
      <div class="sbx-glyphs__grid">
        <button
          v-for="name in TREE_ICONS"
          :key="name"
          type="button"
          class="sbx-glyphs__icon"
          :class="[glyph.color && `sbx-glyph--${glyph.color}`, { 'is-on': name === glyph.icon }]"
          :aria-label="name.replace(/-\d+$/, '').replace(/-/g, ' ')"
          :aria-pressed="name === glyph.icon"
          :title="name.replace(/-\d+$/, '').replace(/-/g, ' ')"
          @click="save({ icon: name === glyph.icon ? '' : name })"
        ><SbIcon :name="name" :size="16" /></button>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import SbIcon from './SbIcon.vue';
import TreeGlyph from './TreeGlyph.vue';
import { TREE_ICONS, TREE_COLORS } from '../../../tree-icons.js';

const props = defineProps({ project: { type: Object, required: true } });

const buttonRef = ref(null);
const panelRef = ref(null);
const open = ref(false);
const pos = ref({});

// Shown at once: the list comes back with it a moment later.
const saved = computed(() => ({ icon: props.project.tree?.icon || '', color: props.project.tree?.color || '' }));
const glyph = ref(saved.value);
watch(saved, (now) => { glyph.value = now; });
watch(() => props.project.projectPath, close);
const shown = computed(() => ({ ...props.project, tree: { ...props.project.tree, ...glyph.value } }));

/** Picking the icon again takes it off. The panel stays: a color goes with it. */
async function save(change) {
  glyph.value = { ...glyph.value, ...change };
  const res = await window.api.setWorktreeGlyph(props.project.projectPath, { ...glyph.value });
  if (res?.ok) return;
  glyph.value = saved.value;
  alert(res?.error || 'Could not save the icon');
}

function close() {
  if (!open.value) return;
  // Focus that is in the panel would go to the page with it.
  if (panelRef.value?.contains(document.activeElement)) buttonRef.value?.focus();
  open.value = false;
  document.removeEventListener('mousedown', close);
  document.removeEventListener('keydown', onKey, true);
  window.removeEventListener('resize', close);
}

// Before the label's own Escape, which would close the field as well.
function onKey(e) {
  if (e.key !== 'Escape') return;
  e.stopPropagation();
  close();
}

async function toggle() {
  if (open.value) { close(); return; }
  open.value = true;
  pos.value = { visibility: 'hidden' };
  document.addEventListener('mousedown', close);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', close);
  await nextTick();
  const at = buttonRef.value?.getBoundingClientRect();
  const { offsetWidth: w = 0, offsetHeight: h = 0 } = panelRef.value || {};
  if (!at) return;
  const below = at.bottom + 6;
  pos.value = {
    left: `${Math.max(8, Math.min(at.left, window.innerWidth - w - 8))}px`,
    top: `${below + h > window.innerHeight - 8 ? Math.max(8, at.top - h - 6) : below}px`,
  };
}

onBeforeUnmount(close);
</script>
