<template>
  <div id="jsonl-viewer-header">
    <span id="jsonl-viewer-title">{{ title }}</span>
    <span id="jsonl-viewer-session-id">{{ sessionId }}</span>
  </div>
  <TranscriptView ref="viewRef" :note="note" />
</template>

<script setup>
// "View messages": the whole transcript of a session, read and not resumed. It
// is drawn by what draws the chat — see TranscriptView.vue.
import { ref, watch } from 'vue';
import { store } from '../store.js';
import { sessionTitle } from '../session-title.js';
import TranscriptView from './TranscriptView.vue';

const title = ref('Message History');
const sessionId = ref('');
const note = ref('');
const viewRef = ref(null);

// A closed viewer keeps its markup, and a transcript is tens of thousands of
// nodes; leaving it in the document makes every later layout in the app pay for
// a view nobody is looking at. The component stays mounted — `v-show` is right
// here, rebuilding the subtree on every open would be worse — but its contents
// go. Watched rather than cleared by each caller: `showJsonl` is turned off from
// half a dozen places in App.vue, and this is the one that has to be right.
watch(() => store.showJsonl, (showing) => {
  if (showing) return;
  viewRef.value?.clear();
  sessionId.value = '';
});

async function open(session) {
  const id = session.sessionId;
  title.value = sessionTitle(session, id);
  sessionId.value = id;
  note.value = 'Loading messages…';
  viewRef.value?.clear();

  const [result, planned] = await Promise.all([
    window.api.readSessionJsonl(id),
    window.api.sessionPlan(id).catch(() => null),
  ]);
  if (sessionId.value !== id) return;          // closed, or another one opened
  if (result.error) { note.value = `Error loading messages: ${result.error}`; return; }
  const rows = await viewRef.value.show(
    result.entries, planned?.ok ? { sessionId: id, plan: planned.plan } : null,
  );
  note.value = rows ? '' : 'No messages found in this session.';
}

defineExpose({ open });
</script>
