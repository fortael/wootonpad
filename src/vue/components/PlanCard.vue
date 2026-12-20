<template>
  <ol ref="listRef" class="sbx-plan">
    <li v-if="card.intro" class="sbx-plan__intro">{{ card.intro }}</li>
    <li v-for="step in card.steps" :key="step.key" class="sbx-plan__step" :class="`is-${step.status}`">
      <div class="sbx-plan__line">
      <component
        :is="step.canOpen ? 'button' : 'div'"
        class="sbx-plan__row"
        :type="step.canOpen ? 'button' : null"
        :aria-expanded="step.canOpen ? isOpen(step) : null"
        @click="step.canOpen && toggle(step)"
      >
        <span class="sbx-plan__mark" aria-hidden="true">
          <svg v-if="step.status === 'completed'" viewBox="0 0 16 16">
            <circle cx="8" cy="8" r="7" fill="currentColor" />
            <path d="M4.8 8.2l2.1 2.1 4.3-4.6" fill="none" stroke="var(--surface-panel)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <svg v-else-if="step.status === 'in_progress'" class="sbx-plan__spin" viewBox="0 0 16 16">
            <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-opacity="0.35" stroke-width="1.5" />
            <path d="M8 1.75a6.25 6.25 0 0 1 6.25 6.25" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
          </svg>
          <svg v-else viewBox="0 0 16 16">
            <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2.75 2.75" />
          </svg>
        </span>
        <span class="sbx-plan__text">{{ step.content }}</span>
        <SbIcon v-if="step.canOpen" name="chevron-down" :size="13" class="sbx-plan__chevron" />
      </component>
      <!-- What Claude was shown while on it, told without opening the step. -->
      <span v-if="shots[step.key]" class="jsonl-tool-shots">
        <template v-if="shots[step.key].total > shots[step.key].small.length">+{{ shots[step.key].total - shots[step.key].small.length }}</template>
        <button
          v-for="(src, i) in shots[step.key].small"
          :key="i"
          type="button"
          class="jsonl-tool-shot"
          :aria-label="`Open screenshot of “${step.content}”`"
          @click.stop="openShot(step.key, shots[step.key].total - shots[step.key].small.length + i)"
        ><img :src="src" alt="" /></button>
      </span>
      </div>
      <div v-if="isOpen(step)" class="sbx-plan__work">
        <div :ref="el => hold(step.key, el)"></div>
        <div v-if="notes[step.key]" class="sbx-plan__note">{{ notes[step.key] }}</div>
      </div>
    </li>
  </ol>
</template>

<script setup>
// One plan, drawn as a card in the chat — see session-plan.js. A step opens to
// what Claude did while it was in progress, read from the transcript then
// rather than carried along with every plan.
import { reactive, ref, watch, onMounted, onBeforeUnmount } from 'vue';
import SbIcon from './SbIcon.vue';
import { shrink, openLightbox } from '../message-render.js';

const props = defineProps({
  sessionId: { type: String, required: true },
  card: { type: Object, required: true },
  // Transcript records → a fragment of the chat's own rows.
  renderEntries: { type: Function, required: true },
  // Moves with every live message; an open step in progress is read again.
  revision: { type: Number, default: 0 },
});

const REFRESH_MS = 1000;
const SHOTS_MS = 3000;

const open = reactive(new Set());
/** step key → what to say under its work, or instead of it */
const notes = reactive({});
const holders = new Map();
let refreshTimer = 0;

const isOpen = step => open.has(step.key);

function hold(key, el) {
  if (el) holders.set(key, el);
  else holders.delete(key);
}

function toggle(step) {
  if (open.delete(step.key)) return;
  open.add(step.key);
  notes[step.key] = 'Loading…';
  load(step.key);
}

async function load(key) {
  const res = await window.api.sessionPlanStep(props.sessionId, props.card.id, key).catch(() => null);
  const holder = holders.get(key);
  if (!holder) return;                       // closed while it was being read
  if (!res?.ok) { notes[key] = 'Could not read what was done here.'; return; }
  holder.replaceChildren(props.renderEntries(res.entries));
  notes[key] = res.truncated ? 'Only the start is shown; the rest is in the chat.'
    : res.entries.length ? '' : 'Nothing recorded for this step.';
}

/** step key → how many screenshots it had, and the last few made small */
const shots = reactive({});
const listRef = ref(null);
let shotsTimer = 0;
let onScreen = null;

async function loadShots() {
  const found = await window.api.sessionPlanShots?.(props.sessionId, props.card.id).catch(() => null);
  for (const [key, { total, last }] of Object.entries(found || {})) {
    if (shots[key]?.total === total) continue;
    const small = await Promise.all(last.map(src => shrink(src).catch(() => '')));
    shots[key] = { total, small: small.filter(Boolean) };
  }
}

async function openShot(key, at) {
  const all = (await window.api.sessionPlanShots(props.sessionId, props.card.id, key).catch(() => null))?.[key]?.last || [];
  openLightbox(all[at], all);
}

// A long session has dozens of plans: each is asked about once it is in sight.
onMounted(() => {
  onScreen = new IntersectionObserver((seen) => {
    if (!seen.some(s => s.isIntersecting)) return;
    onScreen.disconnect();
    loadShots();
  });
  onScreen.observe(listRef.value);
});

watch(() => [props.revision, props.card], () => {
  // A finished plan has all the screenshots it will have.
  if (!props.card.doneAt && !shotsTimer) shotsTimer = setTimeout(() => { shotsTimer = 0; loadShots(); }, SHOTS_MS);
});

watch(() => props.card.doneAt, (done) => { if (done) loadShots(); });

watch(() => [props.revision, props.card], () => {
  if (refreshTimer || !open.size) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = 0;
    for (const key of open) {
      // Drawing it again would close whatever is being read inside it.
      if (!holders.get(key)?.querySelector('.is-open')) load(key);
    }
  }, REFRESH_MS);
});

onBeforeUnmount(() => {
  clearTimeout(refreshTimer);
  clearTimeout(shotsTimer);
  onScreen?.disconnect();
});
</script>
