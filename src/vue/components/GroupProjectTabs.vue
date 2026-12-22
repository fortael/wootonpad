<template>
  <!-- Which of a group's projects a side panel pane is about. -->
  <div class="sbx-sidepanel__subtabs sbx-sidepanel__projtabs">
    <button
      v-for="path in paths"
      :key="path"
      type="button"
      class="sbx-sidepanel__subtab sbx-sidepanel__projtab"
      :class="{ 'is-active': path === active }"
      :title="path"
      @click="$emit('pick', path)"
    >
      <ProjectAvatar class="sbx-sidepanel__projavatar" :project-path="path" />
      {{ path.split(/[\\/]/).filter(Boolean).pop() || path }}
      <span v-if="counts[path]?.changedCount" class="sbx-sidepanel__subcount">{{ counts[path].changedCount }}</span>
      <span v-if="counts[path]?.unpushedCount" class="sbx-sidepanel__subcount is-unpushed">{{ counts[path].unpushedCount }}↑</span>
    </button>
  </div>
</template>

<script setup>
import ProjectAvatar from './ProjectAvatar.vue';

defineProps({
  paths: { type: Array, required: true },
  active: { type: String, default: '' },
  counts: { type: Object, default: () => ({}) },
});
defineEmits(['pick']);
</script>
