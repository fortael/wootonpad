<template>
  <!-- No status dot. It was always the same colour whatever the account was
       doing, so it carried nothing the name beside it did not already say.
       The dropdown's own dot stays: there it marks which account is active,
       which is a real distinction between rows. -->
  <button class="account-btn-vue" data-tooltip="Switch account" @click.stop="toggle">
    <span class="account-btn-name">{{ activeName }}</span>
    <span class="account-btn-chips">
      <!-- One number here, the 5-hour one; both are spelled out in the list. -->
      <span v-if="active.length" class="account-chip">
        <UsageRing v-bind="wheel(active)" />
        <span class="account-limit" :class="`account-limit--${active[0].key}`">{{ active[0].pct }}%</span>
      </span>
    </span>
    <svg width="10" height="6" viewBox="0 0 10 6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M1 1l4 4 4-4"/>
    </svg>
  </button>

  <div v-if="open" class="account-dropdown-vue">
    <div
      v-for="acc in accounts"
      :key="acc.id"
      class="acct-dd-item"
      :class="{ active: acc.id === activeAccountId }"
      @click="onSwitch(acc.id)"
    >
      <span class="acct-dd-dot"></span>
      <span class="acct-dd-name">{{ acc.name }}</span>
      <span class="acct-dd-chips">
        <span v-if="limits(acc.id).length" class="account-chip">
          <UsageRing v-bind="wheel(limits(acc.id))" />
          <span
            v-for="limit in limits(acc.id)"
            :key="limit.key"
            class="account-limit"
            :class="`account-limit--${limit.key}`"
          >{{ limit.pct }}% {{ limit.label }}</span>
        </span>
      </span>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue';
import UsageRing from './UsageRing.vue';
import { store } from '../store.js';
import { resetsIn, WINDOW_LABEL, WINDOWS } from '../rate-limits.js';

const props = defineProps({
  callbacks: { type: Object, required: true },
});

const accounts = ref([]);
const activeAccountId = ref('default');
const usage = ref({});
const open = ref(false);

const activeName = computed(() => {
  const acc = accounts.value.find(a => a.id === activeAccountId.value);
  return acc?.name ?? 'Default';
});

const active = computed(() => limits(activeAccountId.value));

const FULL_NAME = { five: '5-hour', seven: '7-day' };

function limit(key, label, pct, note = '') {
  return { key, label, pct, title: `${pct}% of the ${FULL_NAME[key]} limit used${note}` };
}

// [{ key: 'five' | 'seven', label, pct, title }], the 5-hour window first —
// whichever of the two is known.
//
// The plan's own windows come first when they are known: they are what the CLI
// itself reports (see rate-limits.js), where the cached `usage` is only as of
// the last time the account's usage was read.
//
// Only for the active account — a limit is reported by a session, and only the
// active account has any.
function limits(id) {
  if (id === activeAccountId.value && planLimits.value.length) return planLimits.value;
  const u = usage.value[id];
  if (!u || u._error || u._rateLimited) return [];
  const out = [];
  if (u.session != null) out.push(limit('five', '5h', u.session));
  if (u.weekAll != null) out.push(limit('seven', '7d', u.weekAll));
  return out;
}

const planLimits = computed(() => {
  const plan = store.rateLimits;
  if (!plan?.windows) return [];
  const taken = new Date(plan.updatedAt).toLocaleTimeString();
  return WINDOWS
    .filter(name => plan.windows[name])
    .map((name) => {
      const w = plan.windows[name];
      const left = resetsIn(w.resetsAt);
      return limit(
        name === 'five_hour' ? 'five' : 'seven',
        WINDOW_LABEL[name],
        w.utilization,
        (left ? `, resets in ${left}` : '') + `\nAs of ${taken}`,
      );
    })
    .sort((a, b) => (a.key === 'five' ? 0 : 1) - (b.key === 'five' ? 0 : 1));
});

/** Both limits in one wheel: 5 hours outside, 7 days inside. */
function wheel(list) {
  const of = key => list.find(l => l.key === key)?.pct;
  return {
    value: of('five') ?? 0,
    inner: of('seven') ?? null,
    size: 18,
    thickness: 3.5,
    label: list.map(l => l.title).join('\n'),
  };
}

function toggle() {
  open.value = !open.value;
}

function close() {
  open.value = false;
}

async function onSwitch(id) {
  close();
  if (id !== activeAccountId.value) {
    await props.callbacks.switchAccount?.(id);
  }
}

function onDocumentClick() {
  close();
}

onMounted(() => {
  document.addEventListener('click', onDocumentClick);
});

onUnmounted(() => {
  document.removeEventListener('click', onDocumentClick);
});

defineExpose({
  // This is the one account list that is loaded at startup rather than when a
  // tab is opened, so it is also where the store copy the collapsed rail reads
  // comes from.
  setAccounts(list, activeId, usageObj) {
    accounts.value = list;
    store.accounts = list || [];
    if (activeId !== undefined) {
      activeAccountId.value = activeId;
      store.activeAccountId = activeId;
    }
    if (usageObj !== undefined) usage.value = usageObj;
  },
  setActiveAccount(id) { activeAccountId.value = id; store.activeAccountId = id; },
  setUsage(usageObj) { usage.value = { ...usageObj }; },
  close,
});
</script>
