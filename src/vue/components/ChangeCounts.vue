<template>
  <!-- What is uncommitted in a working tree: lines, and files git has not been
       told about, which are in no line count. -->
  <span v-if="info?.added" class="project-env-added">+{{ info.added }}</span>
  <span v-if="info?.deleted" class="project-env-deleted">−{{ info.deleted }}</span>
  <span v-if="info?.untracked" class="project-env-new" :title="`${info.untracked} new file${info.untracked === 1 ? '' : 's'}, not added to git`">{{ info.untracked }} new</span>
  <span v-if="sayClean && info?.branch && !info.added && !info.deleted && !info.untracked" class="project-env-clean">clean</span>
</template>

<script setup>
defineProps({
  // get-project-info's answer, or nothing while it is on its way.
  info: { type: Object, default: null },
  // Say so when there is nothing, rather than leave it to be guessed.
  sayClean: { type: Boolean, default: false },
});
</script>
