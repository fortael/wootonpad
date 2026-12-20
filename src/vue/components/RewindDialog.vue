<template>
  <!-- What putting the files back would do, before it does it: there is no way
       forward again except a later message's own copies. -->
  <div ref="rootRef" class="sbx-req" tabindex="-1" role="dialog" aria-modal="true" @keydown="onKey">
    <div class="sbx-req__head">
      <SbIcon name="rotate-ccw" :size="13" />
      <span class="sbx-req__q">{{ heading }}</span>
      <span v-if="!plan.error && files.length" class="sbx-req__subject">
        <span class="pv-added">+{{ plan.insertions || 0 }}</span> <span class="pv-deleted">−{{ plan.deletions || 0 }}</span>
      </span>
    </div>
    <div class="sbx-req__body">
      <p v-if="plan.error" class="sbx-req__desc">{{ plan.error }}</p>
      <template v-else-if="files.length">
        <ul class="sbx-rewind__files">
          <li v-for="file in files" :key="file" :title="file">{{ short(file) }}</li>
        </ul>
        <p class="sbx-req__desc">
          Anything changed in these files since then goes, your own edits too. Files made or changed by
          commands stay as they are, and so does the conversation.
          <template v-if="plan.skippedForFailedBackup"> {{ plan.skippedForFailedBackup }} more could not be copied in time and stay too.</template>
        </p>
      </template>
      <p v-else class="sbx-req__desc">Claude has not edited any files since this message.</p>
    </div>
    <div class="sbx-req__actions">
      <span class="sbx-req__spacer"></span>
      <button type="button" class="pv-gen-style-btn" @click="emit('close')">{{ canGo ? 'Cancel' : 'Close' }} <kbd class="sbx-req__key">esc</kbd></button>
      <button v-if="canGo" type="button" class="pv-action-btn" :disabled="working" @click="emit('confirm')">
        {{ working ? 'Putting back…' : 'Put files back' }}
      </button>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, ref } from 'vue';
import SbIcon from './SbIcon.vue';

const props = defineProps({
  // The dry run's answer, or { error }
  plan: { type: Object, required: true },
  projectPath: { type: String, default: '' },
  working: Boolean,
});
const emit = defineEmits(['confirm', 'close']);

const rootRef = ref(null);
const files = computed(() => props.plan.filesChanged || []);
const canGo = computed(() => !props.plan.error && files.value.length > 0);
const heading = computed(() => (props.plan.error ? 'The files cannot be put back'
  : files.value.length ? `Put ${files.value.length} file${files.value.length === 1 ? '' : 's'} back to before this message?`
    : 'Nothing to put back'));

const short = file => (file.startsWith(`${props.projectPath}/`) ? file.slice(props.projectPath.length + 1) : file);

// Not Enter: this is answered on purpose.
function onKey(event) {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  emit('close');
}

onMounted(() => nextTick(() => rootRef.value?.focus()));
</script>
