<template>
  <!-- Opens the changes in the user's own editor, and remembers which one:
       from then on a click on a file goes there as well. -->
  <span v-if="external.editors.length" ref="rootRef" class="sbx-edpick" @mousedown.stop>
    <button
      type="button"
      class="sbx-edpick__main"
      :disabled="external.busy"
      :data-tooltip="open ? null : hint"
      @click.stop="external.editor ? show() : toggle()"
    >
      <img v-if="external.editor?.icon" class="sbx-edpick__icon" :src="external.editor.icon" alt="" />
      <SbIcon v-else name="square-arrow-out-up-right" :size="12" tone="muted" />
      <span class="sbx-edpick__label">{{ external.busy ? 'Opening…' : external.editor ? external.editor.label : 'Open in…' }}</span>
    </button>
    <button
      type="button"
      class="sbx-edpick__more"
      aria-label="Choose an editor"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click.stop="toggle"
    >
      <SbIcon name="chevron-down" :size="11" tone="muted" />
    </button>

    <!-- Teleported: the panel clips what hangs over its edge. -->
    <Teleport to="body">
      <div v-if="open" class="sbx-smenu" :style="pos" role="menu" @mousedown.stop>
        <div class="sbx-smenu__actions">
          <button
            v-for="e in options"
            :key="e.id"
            type="button"
            class="sbx-smenu__item"
            role="menuitemradio"
            :aria-checked="external.chosen === e.id"
            @click="pick(e.id)"
          >
            <img v-if="e.icon" class="sbx-edpick__icon" :src="e.icon" alt="" />
            <SbIcon v-else name="file-diff" :size="14" tone="muted" />
            <span class="sbx-edpick__name">{{ e.label }}</span>
            <SbIcon v-if="external.chosen === e.id" name="check" :size="12" tone="accent" />
          </button>
        </div>
      </div>
    </Teleport>
  </span>
</template>

<script setup>
import { computed, onBeforeUnmount, ref } from 'vue';
import SbIcon from './SbIcon.vue';

// `external` is useExternalEditor()'s: the host opens files through it too.
// With a `file`, the button is about that one rather than every change.
const props = defineProps({
  external: { type: Object, required: true },
  file: { type: String, default: null },
});
const emit = defineEmits(['error']);

const WIDTH = 200;

const rootRef = ref(null);
const open = ref(false);
const pos = ref({});

const options = computed(() => [...props.external.editors, { id: 'none', label: 'WootonPad', icon: null }]);
const hint = computed(() => {
  const name = props.external.editor?.label;
  if (props.file) return name ? `Open this file in ${name}` : 'Open this file in your editor';
  return name ? `Show the changes in ${name}. Files open there too` : 'Review the changes in your editor';
});

async function show() {
  const error = await props.external.open(props.file);
  if (error) emit('error', error);
}

function pick(id) {
  close();
  props.external.choose(id);
  if (id !== 'none') show();
}

function onKey(e) { if (e.key === 'Escape') close(); }

function close() {
  open.value = false;
  document.removeEventListener('mousedown', close);
  document.removeEventListener('keydown', onKey);
  window.removeEventListener('resize', close);
}

function toggle() {
  if (open.value) { close(); return; }
  const rect = rootRef.value.getBoundingClientRect();
  pos.value = { left: `${Math.max(8, rect.right - WIDTH)}px`, top: `${rect.bottom + 6}px`, width: `${WIDTH}px` };
  open.value = true;
  document.addEventListener('mousedown', close);
  document.addEventListener('keydown', onKey);
  window.addEventListener('resize', close);
}

onBeforeUnmount(close);
</script>
