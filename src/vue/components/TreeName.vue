<template>
  <!-- A working tree's folder and branch, and under them the label: what is
       being worked on there. The label is added to the name, never put in its
       place — the folder is how the tree is found on disk. -->
  <span class="sbx-treename">
    <span class="sbx-treename__line">
      <span class="sbx-treename__name">{{ treeName(project) }}</span>
      <span v-if="project.tree?.gone" class="sbx-treename__ref">removed</span>
      <span v-else-if="treeBranch(project)" class="sbx-treename__ref">{{ treeBranch(project) }}</span>
      <span v-if="links.length" class="sbx-treename__links" :data-tooltip="linksHint" :aria-label="linksHint">
        <SbIcon name="link" :size="10" />{{ links.length }}
      </span>
    </span>
    <span v-if="editing" ref="editRef" class="sbx-treename__edit" @click.stop @focusout="onLeave">
      <TreeGlyphPicker :project="project" />
      <input
        ref="inputRef"
        v-model="text"
        class="settings-input sbx-treename__input"
        type="text"
        placeholder="What is being worked on here"
        aria-label="Label of this working tree"
        @keydown.enter.prevent="save"
        @keydown.esc.stop="editing = false"
      />
    </span>
    <span v-else-if="project.tree?.alias" class="sbx-treename__label">{{ project.tree.alias }}</span>
  </span>
</template>

<script setup>
import { computed, nextTick, ref } from 'vue';
import SbIcon from './SbIcon.vue';
import TreeGlyphPicker from './TreeGlyphPicker.vue';
import { treeName, treeBranch } from '../worktrees.js';
import { describeLink } from '../../../work-links.js';

const props = defineProps({ project: { type: Object, required: true } });

/** Tasks and merge requests saved with the tree's branch — WorkLinks.vue lists them. */
const links = computed(() => (props.project.tree?.links || []).map(describeLink));
const linksHint = computed(() => `Saved links: ${links.value.map(l => l.label).join(', ')}`);

const editing = ref(false);
const text = ref('');
const inputRef = ref(null);
const editRef = ref(null);

async function edit() {
  text.value = props.project.tree?.alias || '';
  editing.value = true;
  await nextTick();
  inputRef.value?.focus();
  inputRef.value?.select();
}

/** Saved on leaving the editor, which the icon button and its panel are part of. */
function onLeave(e) {
  const to = e.relatedTarget;
  if (to && (editRef.value?.contains(to) || to.closest('.sbx-glyphs'))) return;
  save();
}

async function save() {
  // Enter takes the field away, which blurs it: once is enough.
  if (!editing.value) return;
  editing.value = false;
  if (text.value.trim() === (props.project.tree?.alias || '')) return;
  const res = await window.api.setWorktreeAlias(props.project.projectPath, text.value);
  if (!res?.ok) alert(res?.error || 'Could not save the label');
}

defineExpose({ edit });
</script>
