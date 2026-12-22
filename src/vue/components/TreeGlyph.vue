<template>
  <SbIcon class="sbx-glyph" :class="color && `sbx-glyph--${color}`" :name="name" :size="size" :tone="color ? 'default' : 'muted'" />
</template>

<script setup>
// A working tree's own glyph, or the one its kind has: a folder for the main
// tree, a branch for the others.
import { computed } from 'vue';
import SbIcon from './SbIcon.vue';

const props = defineProps({
  project: { type: Object, required: true },
  size: { type: Number, default: 13 },
});

const color = computed(() => props.project.tree?.color || '');
const name = computed(() => props.project.tree?.icon || (props.project.tree?.group ? 'layers' : props.project.worktreeOf ? 'git-branch' : 'folder'));
</script>
