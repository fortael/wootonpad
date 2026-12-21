<template>
  <div class="acct-form">
    <input
      ref="searchBox"
      v-model="query"
      class="acct-input acct-input--line"
      placeholder="Search connectors: Jira, Notion, Figma…"
      spellcheck="false"
      @input="scheduleSearch"
    />

    <div v-if="error" class="acct-mcp__status acct-mcp__status--bad">
      {{ error }} <button class="acct-btn" @click="search">Try again</button>
    </div>
    <p v-else-if="loading && !connectors.length" class="acct-section__hint">Loading the directory…</p>
    <p v-else-if="!connectors.length" class="acct-section__hint">
      Nothing found. A server that is not in the directory can be added with Add MCP.
    </p>

    <div v-else class="acct-mcp-list acct-connectors">
      <div v-for="c in connectors" :key="c.id" class="acct-mcp">
        <div class="acct-mcp__head">
          <span class="acct-connectors__mark" aria-hidden="true">{{ c.name.slice(0, 1).toUpperCase() }}</span>
          <span class="acct-mcp__name">{{ c.name }}</span>
          <span v-if="c.author && c.author !== c.name" class="acct-mcp__meta">{{ c.author }}</span>
          <span class="acct-viewer__spacer"></span>
          <span v-if="has(c)" class="acct-chip acct-chip--ok">Added</span>
          <button
            v-else-if="c.via === 'web'"
            class="acct-btn"
            data-tooltip="Only claude.ai can sign in to this one. Sign in there with this account"
            @click="openUrl(c.directoryUrl)"
          >
            Connect on claude.ai
            <SbIcon name="square-arrow-out-up-right" :size="11" />
          </button>
          <button v-else class="acct-btn" :disabled="!!busy" @click="press(c)">
            {{ busy === c.serverName ? 'Connecting…' : 'Connect' }}
          </button>
        </div>
        <div v-if="c.summary" class="acct-mcp__target acct-mcp__target--text">{{ c.summary }}</div>

        <!-- Some services live at an address of the customer's own, or at one
             per region: that has to be known before connecting. -->
        <div v-if="asking === c.id" class="acct-form__row">
          <select v-if="c.options.length" v-model="address" class="acct-input" :aria-label="`Address of ${c.name}`">
            <option v-for="o in c.options" :key="o.url" :value="o.url">
              {{ o.label }}{{ o.description ? ` — ${o.description}` : '' }}
            </option>
          </select>
          <input
            v-else
            v-model="address"
            class="acct-input"
            :placeholder="`Your ${c.name} address, https://…`"
            spellcheck="false"
            @keydown.enter="connect(c)"
          />
          <button v-if="c.ownUrl?.help" class="acct-btn" @click="openUrl(c.ownUrl.help)">Where to find it</button>
          <button class="acct-btn" :disabled="!!busy || !address.trim()" @click="connect(c)">Continue</button>
        </div>
      </div>
      <p v-if="total > connectors.length" class="acct-section__hint">
        {{ connectors.length }} of {{ total }} shown, most used first. Search to narrow it down.
      </p>
    </div>

    <p class="acct-section__hint">
      Connect adds the service to this account in Claude Code and signs in through the browser.
      Connectors you already have on claude.ai come with the account;
      <a href="#" class="acct-login__link" @click.prevent="openUrl('https://claude.ai/customize/connectors')">manage them there</a>.
    </p>
  </div>
</template>

<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue';
import SbIcon from './SbIcon.vue';

const props = defineProps({
  // The account's own rows, to tell what is already there.
  servers: { type: Array, default: () => [] },
  // Name of the server being connected, or null.
  busy: { type: String, default: null },
});
const emit = defineEmits(['connect']);

const query = ref('');
const connectors = ref([]);
const total = ref(0);
const loading = ref(false);
const error = ref('');
const asking = ref(null);
const address = ref('');
const searchBox = ref(null);
let timer = null;
let latest = 0;

const has = c => props.servers.some(s => !s.ignored && (
  s.scope === 'connector'
    ? s.name.toLowerCase() === `claude.ai ${c.name}`.toLowerCase()
    : s.name === c.serverName || (!!c.url && s.url === c.url)));

function openUrl(url) { window.api.openExternal(url); }

async function search() {
  const mine = ++latest;
  loading.value = true;
  error.value = '';
  const res = await window.api.getConnectorDirectory(query.value.trim())
    .catch(err => ({ ok: false, error: err?.message }));
  if (mine !== latest) return;
  loading.value = false;
  if (!res?.ok) { error.value = res?.error || 'The directory could not be loaded.'; return; }
  connectors.value = res.connectors;
  total.value = res.total;
}

function scheduleSearch() {
  clearTimeout(timer);
  timer = setTimeout(search, 150);
}

function press(c) {
  if (!c.options.length && !c.ownUrl) { connect(c); return; }
  asking.value = asking.value === c.id ? null : c.id;
  address.value = c.options[0]?.url || '';
}

function connect(c) {
  if (props.busy) return;
  emit('connect', c, address.value.trim());
  asking.value = null;
  address.value = '';
}

onMounted(() => { search(); searchBox.value?.focus(); });
onBeforeUnmount(() => clearTimeout(timer));
</script>
