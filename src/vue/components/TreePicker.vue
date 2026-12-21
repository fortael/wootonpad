<template>
  <!-- Which of the repository's working trees the page shows — ahead of the
       branch, because a branch is checked out in a tree. -->
  <div v-if="trees.length > 1" class="pv-tree">
    <form v-if="naming" class="pv-tree" @submit.prevent="saveAlias">
      <TreeGlyphPicker :project="current" />
      <input
        ref="inputRef"
        v-model="alias"
        class="settings-input pv-tree__input"
        type="text"
        placeholder="What is being worked on here"
        aria-label="Label of this working tree"
        @keydown.esc.stop="naming = false"
      />
      <button type="submit" class="pv-git-btn">Save</button>
      <button type="button" class="pv-git-btn" @click="naming = false">Cancel</button>
    </form>
    <template v-else>
      <div class="pv-branch-wrap">
        <TreeGlyph class="pv-branch-icon" :project="current" />
        <select class="pv-branch-select pv-tree__select" :value="path" aria-label="Working tree" @change="$emit('pick', $event.target.value)">
          <option v-for="t in trees" :key="t.projectPath" :value="t.projectPath">{{ optionText(t) }}</option>
        </select>
      </div>
      <button type="button" class="pv-git-btn pv-tree__btn" data-tooltip="Label what is worked on in this tree" aria-label="Label this tree" @click="startNaming">
        <SbIcon name="pencil" :size="12" />
      </button>
      <button v-if="current.worktreeOf" type="button" class="pv-git-btn pv-tree__btn" data-tooltip="Delete this tree and its branch" aria-label="Delete this tree" @click="$emit('remove', current)">
        <SbIcon name="trash-2" :size="12" />
      </button>
    </template>
  </div>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import SbIcon from './SbIcon.vue';
import TreeGlyph from './TreeGlyph.vue';
import TreeGlyphPicker from './TreeGlyphPicker.vue';
import { treeTitle } from '../worktrees.js';

const props = defineProps({
  /** Project entries, the main tree first. */
  trees: { type: Array, required: true },
  path: { type: String, required: true },
});
const emit = defineEmits(['pick', 'remove', 'error']);

const naming = ref(false);
const alias = ref('');
const inputRef = ref(null);

const current = computed(() => props.trees.find(t => t.projectPath === props.path) || props.trees[0]);

watch(() => props.path, () => { naming.value = false; });

function optionText(t) {
  return t.worktreeOf ? treeTitle(t) : `${treeTitle(t)} (main tree)`;
}

async function startNaming() {
  alias.value = current.value.tree?.alias || '';
  naming.value = true;
  await nextTick();
  inputRef.value?.focus();
}

async function saveAlias() {
  const res = await window.api.setWorktreeAlias(current.value.projectPath, alias.value);
  if (res?.ok) naming.value = false;
  else emit('error', res?.error || 'Could not save the label');
}
</script>
