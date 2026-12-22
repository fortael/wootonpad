<template>
  <!-- How the work in a tree stands, at the end of its row: its task and its
       first request. Until either has been seen, how many links there are. -->
  <span v-if="marks.length || links.length" class="sbx-treemarks">
    <span
      v-for="{ row, status, look } in marks"
      :key="row.label"
      class="sbx-work__status"
      :class="[look.tone && `is-${look.tone}`, { 'is-request': row.kind === 'request' }]"
      :data-tooltip="`${[row.label, status.title].filter(Boolean).join(' ')} — ${status.text}, seen ${relativeTime(status.at, Date.now())}`"
    ><SbIcon v-if="look.icon" :name="look.icon" :size="10" /><span>{{ status.text }}</span></span>
    <span v-if="!marks.length" class="sbx-treemarks__links" :data-tooltip="linksHint" :aria-label="linksHint">
      <SbIcon name="link" :size="10" />{{ links.length }}
    </span>
  </span>
</template>

<script setup>
import { computed } from 'vue';
import SbIcon from './SbIcon.vue';
import { describeLink, workRows } from '../../../work-links.js';
import { headline } from '../../../link-status.js';
import { linkStatuses, statusLook } from '../link-statuses.js';
import { relativeTime } from '../chat-text.js';
import { store } from '../store.js';

const props = defineProps({ project: { type: Object, required: true } });

/** Tasks and merge requests saved with the tree's branch — WorkLinks.vue lists them. */
const links = computed(() => (props.project.tree?.links || []).map(describeLink));
const linksHint = computed(() => `Saved links: ${links.value.map(l => l.label).join(', ')}`);

const marks = computed(() => {
  const { tree } = props.project;
  if (!tree || tree.gone) return [];
  return headline(workRows(tree, { base: store.taskBaseUrl, gitlab: store.gitlabBaseUrl }), linkStatuses.all).filter(m => m.status?.text)
    .map(m => ({ ...m, look: statusLook(m.row.kind, m.status) }));
});
</script>
