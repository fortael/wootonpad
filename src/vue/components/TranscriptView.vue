<template>
  <!-- The chat's own body, without the composer: one renderer and one
       stylesheet for every transcript. See transcript-paint.js. -->
  <div class="sbx-sdk sbx-sdk--reading">
    <div ref="bodyRef" class="sbx-sdk__body"></div>
    <div v-if="note" class="sbx-sdk__loading">{{ note }}</div>
    <Teleport v-for="card in cards" :key="card.id" :to="nodeFor(card.id)">
      <PlanCard :session-id="planSession" :card="card" :render-entries="paintStep" />
    </Teleport>
  </div>
</template>

<script setup>
// A finished transcript, all of it, to read.
import { ref, nextTick } from 'vue';
import PlanCard from './PlanCard.vue';
import { paintRecords, paintStep, settleRows, placePlanCards, scrollToEnd } from '../transcript-paint.js';
import { deserializePlan, planCards } from '../../../session-plan.js';

defineProps({
  // Said over the transcript: loading, or why there is none.
  note: { type: String, default: '' },
});

const bodyRef = ref(null);
const cards = ref([]);
const planSession = ref('');
let nodes = new Map();

function nodeFor(id) {
  if (!nodes.has(id)) nodes.set(id, document.createElement('div'));
  return nodes.get(id);
}

/**
 * Draw `records` and go to the end.
 * @param {Array<object>} records
 * @param {{ sessionId: string, plan: object }|null} [planned]  whose plan to
 *   draw as cards, as `sessionPlan` answers it
 */
async function show(records, planned = null) {
  clear();
  const body = bodyRef.value;
  if (!body) return 0;
  body.replaceChildren(paintRecords(records, { planCallIds: planned ? new Set() : null }));
  const rows = body.childElementCount;
  settleRows(body);
  if (planned) {
    planSession.value = planned.sessionId;
    cards.value = planCards(deserializePlan(planned.plan));
    placePlanCards(body, cards.value, nodeFor);
    await nextTick();
  }
  scrollToEnd(body);
  return rows;
}

function clear() {
  // The cards first: a teleport outliving its node has nowhere to unmount from.
  cards.value = [];
  nodes = new Map();
  bodyRef.value?.replaceChildren();
}

defineExpose({ show, clear });
</script>
