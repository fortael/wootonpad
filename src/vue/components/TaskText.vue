<template>
  <!-- Text with the task numbers in it made links, once Settings say where a
       number leads. Without that it is plain text. -->
  <span><template v-for="(part, i) in parts" :key="i"><a
    v-if="part.url"
    class="sbx-worklink"
    :href="part.url"
    :data-tooltip="`Open ${part.key}`"
    @click.prevent.stop="open(part.url)"
  >{{ part.text }}</a><template v-else>{{ part.text }}</template></template></span>
</template>

<script setup>
import { computed } from 'vue';
import { splitTasks } from '../../../work-links.js';

const props = defineProps({
  text: { type: String, default: '' },
  /** Task number → its address. */
  urls: { type: Object, default: () => ({}) },
});

const parts = computed(() => splitTasks(props.text).map(p => ({ ...p, url: p.key && props.urls[p.key] })));

function open(url) { window.api?.openExternal?.(url); }
</script>
