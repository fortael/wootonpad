<template>
  <!-- What this working tree is for: its label, its task and its merge
       requests. Kept with the tree and its branch in git — a group's, in
       the app's database — so the next session here — and its agent, through work_context — has them too. -->
  <section v-if="tree" class="sbx-work">
    <div class="sbx-sidepanel__seclabel">
      Task and links
      <button v-if="tree.branch || tree.group" type="button" class="sbx-sidepanel__linkbtn" @click="start('link')">+ Add</button>
    </div>

    <div class="sbx-work__head">
    <TreeGlyphPicker v-if="!tree.group" :project="project" />
    <input
      v-if="editing === 'label'"
      ref="inputRef"
      v-model="text"
      class="settings-input sbx-work__input"
      type="text"
      placeholder="DEV-123 What is being worked on"
      aria-label="Label of this working tree"
      @keydown.enter.prevent="saveLabel"
      @keydown.esc.stop="editing = ''"
      @blur="saveLabel"
    />
    <button v-else type="button" class="sbx-work__label" data-tooltip="Edit label" @click="start('label')">
      <span :class="{ 'is-empty': !tree.alias }">{{ tree.alias || 'Label what is being worked on here' }}</span>
      <SbIcon name="pencil" :size="11" tone="muted" />
    </button>
    </div>

    <!-- One card per task or request: what it is called, whose it is, how it
         stands. The name is known once somebody has read it. A task that is
         part of another one here shares its card, under it. -->
    <div v-for="stack in stacks" :key="stack[0].row.url || stack[0].row.label" class="sbx-embeds">
    <div
      v-for="({ row, depth }, i) in stack"
      :key="row.url || row.label"
      class="sbx-embed"
      :class="{ 'is-child': depth }"
      :style="{ '--service': row.site.color, '--depth': depth, '--line-top': lineTop(stack, i) }"
    >
      <component
        :is="row.url ? 'a' : 'div'"
        class="sbx-embed__body"
        :href="row.url || null"
        :title="[row.label, row.status?.title, row.status?.into && `${row.status.from} → ${row.status.into}`, row.url].filter(Boolean).join('\n')"
        @click.prevent="row.url && open(row.url)"
      >
        <span class="sbx-embed__icon"><SbIcon :name="iconOf(row)" :size="14" /></span>
        <span class="sbx-embed__text">
          <span class="sbx-embed__title">{{ row.status?.title || row.label }}</span>
          <span class="sbx-embed__sub">
            <span v-if="row.status?.title" class="sbx-embed__key">{{ row.label }}</span>
            <span class="sbx-embed__note">{{ row.note }}{{ stack.length > 1 && !depth ? ' · parent' : '' }}</span>
          </span>
          <span v-if="row.status?.into" class="sbx-embed__branches">
            <span>{{ row.status.from }}</span><span aria-label="into">→</span><span>{{ row.status.into }}</span>
          </span>
        </span>
        <span
          v-if="row.status?.text"
          class="sbx-work__status"
          :class="row.look.tone && `is-${row.look.tone}`"
          :data-tooltip="`${row.status.text} — seen ${relativeTime(row.status.at, now)}`"
        ><SbIcon v-if="row.look.icon" :name="row.look.icon" :size="11" /><span>{{ row.status.text }}</span></span>
      </component>
      <span v-if="movable" class="sbx-embed__moves">
        <template v-if="moves.get(row.url)?.up || moves.get(row.url)?.down">
          <button type="button" data-tooltip="Move up" aria-label="Move up" :disabled="!moves.get(row.url).up" @click="move(moves.get(row.url).up)"><SbIcon name="chevron-up" :size="11" /></button>
          <button type="button" data-tooltip="Move down" aria-label="Move down" :disabled="!moves.get(row.url).down" @click="move(moves.get(row.url).down)"><SbIcon name="chevron-down" :size="11" /></button>
        </template>
      </span>
      <button
        v-if="row.saved"
        type="button"
        class="sbx-work__drop"
        data-tooltip="Remove link"
        aria-label="Remove link"
        @click="change({ remove: [row.url] })"
      ><SbIcon name="x" :size="11" tone="muted" /></button>
    </div>
    </div>

    <div v-if="canAsk" class="sbx-work__foot">
      <button type="button" class="sbx-work__refresh" :class="{ 'is-busy': refreshing }" :disabled="refreshing" @click="refreshNow">
        <SbIcon name="refresh-cw" :size="11" />{{ refreshing ? 'Updating…' : 'Update statuses' }}
      </button>
      <span v-if="seenAt" class="sbx-work__seen">seen {{ relativeTime(seenAt, now) }}</span>
    </div>
    <p v-for="p in problems" :key="p.text" class="sbx-work__problem">
      {{ p.text }}
      <button v-if="p.setting" type="button" class="sbx-sidepanel__linkbtn" @click="openSetting(p)">Open Settings</button>
    </p>

    <input
      v-if="editing === 'link'"
      ref="inputRef"
      v-model="text"
      class="settings-input sbx-work__input"
      type="text"
      placeholder="DEV-123, !42, group/app!42 or a link — several at once is fine"
      aria-label="Tasks and merge requests to add"
      @keydown.enter.prevent="addLink"
      @keydown.esc.stop="editing = ''"
    />
    <p v-if="error" class="sbx-work__error">{{ error }}</p>
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { store } from '../store.js';
import SbIcon from './SbIcon.vue';
import TreeGlyphPicker from './TreeGlyphPicker.vue';
import { workRows } from '../../../work-links.js';
import { stackRows, moveRow, rowStatusId } from '../../../link-status.js';
import { linkStatuses, requestIcon, statusLook } from '../link-statuses.js';
import { relativeTime } from '../chat-text.js';
import { placeAt } from '../worktrees.js';

const props = defineProps({ projectPath: { type: String, default: '' } });

/** Settings this window has already taken the user to. */
const sentTo = new Set();

const ICONS = { task: 'square-kanban', link: 'square-arrow-out-up-right' };
const iconOf = row => (row.kind === 'request' ? requestIcon(row.status?.state) : ICONS[row.kind]);

/** Whose page a link is, in the colours of the chat's cards (mcp-tools.js). */
function siteOf({ kind, url }) {
  if (kind === 'request') {
    return /\/merge_requests\//.test(url) ? { name: 'GitLab', color: '#e07b39' } : { name: 'GitHub', color: '#8a7bd8' };
  }
  return kind === 'task' ? { name: 'Jira', color: '#3f7fe0' } : { name: '', color: 'var(--text-tertiary)' };
}

const project = computed(() => placeAt(store.allProjects, props.projectPath));
const tree = computed(() => {
  const own = project.value?.tree;
  return own && !own.gone ? own : null;
});

/** The task first — read from the label or the branch, or saved — then the rest. */
const rows = computed(() => {
  const known = workRows(tree.value, { base: store.taskBaseUrl, gitlab: store.gitlabBaseUrl });
  return known.map((row) => {
    const site = siteOf(row);
    const note = row.project
      || (row.kind === 'link' ? row.url.replace(/^https?:\/\//, '') : '')
      || (row.url ? site.name : 'Set the Jira address in Settings → Integrations to open it');
    const status = linkStatuses.all[rowStatusId(row)];
    return { ...row, site, note, status, look: statusLook(row.kind, status) };
  });
});

/** Where a child's line starts: under its parent's icon, or at the sibling before it. */
function lineTop(stack, i) {
  let up = i - 1;
  while (up > 0 && stack[up].depth > stack[i].depth) up--;
  return up > 0 && stack[up].depth === stack[i].depth ? `${(i - up - 0.5) * -100}%` : '-10px';
}

const stacks = computed(() => stackRows(rows.value, key => linkStatuses.all[key]?.parent));

/** A row's neighbours to change places with: the new order, or null at an end. */
const moves = computed(() => new Map(rows.value.filter(r => r.saved).map(r => [r.url, {
  up: moveRow(stacks.value, r.url, -1), down: moveRow(stacks.value, r.url, 1),
}])));
/** Room for the arrows is kept in every row once one of them can move. */
const movable = computed(() => [...moves.value.values()].some(m => m.up || m.down));

// How they stand — link-status.js: as a session's agent last read them, or as
// GitHub, GitLab and Jira answer while the pane is open or on the button.
const ASK_EVERY_MS = 2 * 60 * 1000;
const problems = ref([]);
const now = ref(Date.now());
const refreshing = ref(false);
const canAsk = computed(() => rows.value.some(r => r.kind !== 'link'));
/** When the one looked at longest ago was seen. Merged is for good, and not looked at again. */
const seenAt = computed(() => {
  const times = rows.value.filter(r => r.status?.text && r.status.state !== 'merged').map(r => r.status.at);
  return times.length ? Math.min(...times) : 0;
});

/**
 * `force` asks about everything, however fresh. Only then is it said what is
 * not set up: a pane that is just open does not nag.
 */
async function refresh(force = false) {
  const path = props.projectPath;
  now.value = Date.now();
  if (!path || !canAsk.value) return [];
  const res = await window.api.refreshLinkStatuses(path, { force }).catch(() => null);
  if (path !== props.projectPath) return [];
  now.value = Date.now();
  const said = res ? res.problems || [] : [{ text: 'Could not update the statuses' }];
  problems.value = force ? said : said.filter(p => !p.missing || problems.value.some(q => q.text === p.text));
  return said;
}

async function refreshNow() {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    const wanting = (await refresh(true)).find(p => p.setting);
    // Taken there once; after that the line below says it, with a way there.
    if (wanting && !sentTo.has(wanting.setting)) {
      sentTo.add(wanting.setting);
      openSetting(wanting);
    }
  } finally { refreshing.value = false; }
}

function openSetting({ setting, text }) {
  window.openSettingsViewer?.('global', null, { tab: 'integrations', field: setting, notice: text });
}

function move(order) { if (order) change({ order }); }
defineExpose({ refresh });

let timer = null;
onMounted(() => { timer = setInterval(() => refresh(), ASK_EVERY_MS); });
onBeforeUnmount(() => clearInterval(timer));
watch(() => linkStatuses.all, () => { now.value = Date.now(); });
watch(() => [props.projectPath, ...(tree.value?.links || [])].join('\n'), () => { problems.value = []; refresh(); }, { immediate: true });

const editing = ref('');
const text = ref('');
const error = ref('');
const inputRef = ref(null);

// Half-typed text belongs to the tree it was typed for.
watch(() => props.projectPath, () => { editing.value = ''; error.value = ''; });

async function start(what) {
  text.value = what === 'label' ? tree.value.alias : '';
  error.value = '';
  editing.value = what;
  await nextTick();
  inputRef.value?.focus();
}

function open(url) { window.api.openExternal(url); }

async function change(what) {
  const res = await window.api.setWorkLinks(props.projectPath, what);
  error.value = res?.ok ? '' : (res?.error || 'Could not save the link');
  return !error.value;
}

async function addLink() {
  const add = text.value.split(/[\s,]+/).filter(Boolean);
  if (!add.length || await change({ add })) editing.value = '';
}

async function saveLabel() {
  // Enter takes the field away, which blurs it: once is enough.
  if (editing.value !== 'label') return;
  editing.value = '';
  if (text.value.trim() === tree.value?.alias) return;
  const res = await window.api.setWorktreeAlias(props.projectPath, text.value);
  if (!res?.ok) error.value = res?.error || 'Could not save the label';
}
</script>
