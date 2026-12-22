<template>
  <section class="lp-mcp">
    <div class="lp-section-inner">
      <h2 class="lp-section-title">Styled MCP responses</h2>
      <p class="lp-section-subtitle">
        MCP servers answer in JSON. Wooton Pad shows what it says. These cards are
        drawn by the app's own chat on made-up data: click a header for the call,
        or “Show result” for the answer as it came.
      </p>

      <div class="lp-mcp__layout">
        <nav class="lp-mcp__nav" aria-label="Services">
          <template v-for="group in GROUPS" :key="group.label">
            <h3>{{ group.label }}</h3>
            <a v-for="s in group.services" :key="s.id" :href="`#mcp-${s.id}`" :style="{ '--service': s.color }">
              <SbIcon :name="s.icon" :size="14" />
              {{ s.label }}
            </a>
          </template>
        </nav>

        <div class="lp-mcp__list">
          <article v-for="s in SERVICES" :id="`mcp-${s.id}`" :key="s.id" class="lp-mcp__service" :style="{ '--service': s.color }">
            <h3>
              <SbIcon :name="s.icon" :size="16" />
              {{ s.label }}
              <span v-if="s.draft" class="lp-mcp__draft">Design preview</span>
            </h3>
            <p>{{ s.text }}</p>
            <!-- The chat's own wrapper, as in TranscriptView.vue. -->
            <div class="sbx-sdk lp-mcp__chat" @click="stay">
              <div :ref="el => { bodies[s.id] = el; }" class="sbx-sdk__body"></div>
            </div>
          </article>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup>
import { onMounted } from 'vue';
import SbIcon from '../vue/components/SbIcon.vue';
import { paintRecords } from '../vue/transcript-paint.js';
import { SHOWCASE, recordsOf } from './mcp-showcase.js';
import { DRAFTS } from './mcp-drafts.js';

const GROUPS = [
  { label: 'In the app', services: SHOWCASE },
  { label: 'Design previews', services: DRAFTS.map(s => ({ ...s, draft: true })) },
].filter(g => g.services.length);
const SERVICES = GROUPS.flatMap(g => g.services);

const bodies = {};

/** The addresses are as invented as the rest; the links are there to be seen. */
function stay(event) {
  if (event.target.closest('a')) event.preventDefault();
}

onMounted(() => {
  for (const service of SERVICES) {
    const body = bodies[service.id];
    const idOf = i => `${service.id}-${i}`;
    body.replaceChildren(paintRecords(service.examples.flatMap((example, i) => recordsOf(example, idOf(i)))));
    service.examples.forEach((example, i) => example.draw?.(body.querySelector(`[data-tool-use-id="${idOf(i)}"]`)));
  }
});
</script>
