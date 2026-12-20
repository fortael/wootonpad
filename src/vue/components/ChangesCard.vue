<template>
  <section class="sbx-changes" aria-label="Changed files">
    <header class="sbx-changes__head">
      <span class="sbx-changes__title">Changed {{ card.files.length }} file{{ card.files.length === 1 ? '' : 's' }}</span>
      <span class="sbx-changes__added">+{{ card.added }}</span>
      <span class="sbx-changes__deleted">−{{ card.deleted }}</span>
      <button type="button" class="sbx-changes__link" @click="emit('review', null)">View changes</button>
    </header>
    <ul class="sbx-changes__list" :style="countWidths">
      <li v-for="row in shown" :key="row.path">
        <button type="button" class="sbx-changes__row" :title="row.path" @click="emit('review', row)">
          <SbIcon name="file" :size="13" class="sbx-changes__icon" />
          <span class="sbx-changes__name">{{ row.name }}</span>
          <span v-if="MARKS[row.status]" class="sbx-changes__mark" :class="`is-${row.status}`">{{ MARKS[row.status] }}</span>
          <span v-if="row.folder" class="sbx-changes__folder">{{ row.folder }}</span>
          <span class="sbx-changes__bars" aria-hidden="true">
            <i v-if="row.added" class="is-added" :style="{ width: barWidth(row.added) }"></i>
            <i v-if="row.deleted" class="is-deleted" :style="{ width: barWidth(row.deleted) }"></i>
          </span>
          <span v-if="card.added" class="sbx-changes__count sbx-changes__added">{{ row.added ? `+${row.added}` : '' }}</span>
          <span v-if="card.deleted" class="sbx-changes__count sbx-changes__deleted">{{ row.deleted ? `−${row.deleted}` : '' }}</span>
        </button>
      </li>
      <li v-if="rows.length > SHOWN">
        <!-- Here and not in the side panel: that has only what is uncommitted
             now, and this may be a turn from last month. -->
        <button type="button" class="sbx-changes__row sbx-changes__more" :aria-expanded="open" @click="open = !open">
          {{ open ? 'Show less' : `Show ${rows.length - SHOWN} more` }}
        </button>
      </li>
    </ul>
  </section>
</template>

<script setup>
// What a big piece of work did to the files, under the answer that ended it —
// see turn-changes.js for which turns get one.
import { ref, computed } from 'vue';
import SbIcon from './SbIcon.vue';
import { fileLabels } from '../../../turn-changes.js';

const props = defineProps({
  card: { type: Object, required: true },
});
// A file of the card to look at, or null for the side panel with all of them.
const emit = defineEmits(['review']);

const SHOWN = 3;
const BAR_PX = 48;
const MARKS = { added: 'A', deleted: 'D' };

const open = ref(false);

const rows = computed(() => {
  const labels = fileLabels(props.card.files.map(f => f.path));
  return props.card.files.map((file, i) => ({ ...file, ...labels[i] }));
});
const shown = computed(() => (open.value ? rows.value : rows.value.slice(0, SHOWN)));

// Against the longest bar of the card; the smallest edit still leaves a dot.
const longest = computed(() => Math.max(1, ...props.card.files.flatMap(f => [f.added, f.deleted])));
const barWidth = lines => `${Math.max(4, Math.round((lines / longest.value) * BAR_PX))}px`;

// Every row is laid out by itself, so the widest number is what lines them up.
// A sign is wider than a digit, hence the half.
const widest = key => `${Math.max(...props.card.files.map(f => String(f[key]).length)) + 1.5}ch`;
const countWidths = computed(() => ({ '--added-w': widest('added'), '--deleted-w': widest('deleted') }));
</script>
