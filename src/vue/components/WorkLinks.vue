<template>
  <!-- What this working tree is for: its label, its task and its merge
       requests. Kept with the tree and its branch in git, so the next session
       here — and its agent, through work_context — has them too. -->
  <section v-if="tree" class="sbx-work">
    <div class="sbx-sidepanel__seclabel">
      Task and links
      <button v-if="tree.branch" type="button" class="sbx-sidepanel__linkbtn" @click="start('link')">+ Add</button>
    </div>

    <div class="sbx-work__head">
    <TreeGlyphPicker :project="project" />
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
        :title="[row.label, row.status?.title, row.url].filter(Boolean).join('\n')"
        @click.prevent="row.url && open(row.url)"
      >
        <span class="sbx-embed__icon"><SbIcon :name="iconOf(row)" :size="14" /></span>
        <span class="sbx-embed__text">
          <span class="sbx-embed__title">{{ row.status?.title || row.label }}</span>
          <span class="sbx-embed__sub">
            <span v-if="row.status?.title" class="sbx-embed__key">{{ row.label }}</span>
            <span class="sbx-embed__note">{{ row.note }}{{ stack.length > 1 && !depth ? ' · parent' : '' }}</span>
          </span>
        </span>
        <span
          v-if="row.status?.text"
          class="sbx-work__status"
          :class="row.status.state && `is-${row.status.state}`"
          :data-tooltip="`${row.status.text} — seen ${relativeTime(row.status.at, now)}`"
        >{{ row.status.text }}</span>
      </component>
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
    <p v-if="problem" class="sbx-work__problem">{{ problem }}</p>
    <p v-if="error" class="sbx-work__error">{{ error }}</p>
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { store } from '../store.js';
import SbIcon from './SbIcon.vue';
import TreeGlyphPicker from './TreeGlyphPicker.vue';
import { workOf } from '../../../work-links.js';
import { stackRows, statusId } from '../../../link-status.js';
import { linkStatuses } from '../link-statuses.js';
import { relativeTime } from '../chat-text.js';

const props = defineProps({ projectPath: { type: String, default: '' } });

const ICONS = { task: 'square-kanban', request: 'git-pull-request', link: 'square-arrow-out-up-right' };
const REQUEST_ICONS = { merged: 'git-merge', closed: 'git-pull-request-closed', draft: 'git-pull-request-draft' };
const iconOf = row => (row.kind === 'request' && REQUEST_ICONS[row.status?.state]) || ICONS[row.kind];

/** Whose page a link is, in the colours of the chat's cards (mcp-tools.js). */
function siteOf({ kind, url }) {
  if (kind === 'request') {
    return /\/merge_requests\//.test(url) ? { name: 'GitLab', color: '#e07b39' } : { name: 'GitHub', color: '#8a7bd8' };
  }
  return kind === 'task' ? { name: 'Jira', color: '#3f7fe0' } : { name: '', color: 'var(--text-tertiary)' };
}

const project = computed(() => store.allProjects.find(p => p.projectPath === props.projectPath));
const tree = computed(() => {
  const own = project.value?.tree;
  return own && !own.gone ? own : null;
});

/** The task first — read from the label or the branch, or saved — then the rest. */
const rows = computed(() => {
  const { tasks, links } = workOf(tree.value, { base: store.taskBaseUrl, gitlab: store.gitlabBaseUrl });
  const read = tasks.filter(t => !links.some(l => l.label === t.key)).map(t => ({
    kind: 'task',
    label: t.key,
    url: t.url,
    note: t.url ? '' : 'Set the Jira address in Settings → Integrations to open it',
  }));
  // A request the label names goes with the label, and has nothing to remove.
  const saved = links.map(l => ({ ...l, saved: !l.named, note: l.project || (l.kind === 'link' ? l.url.replace(/^https?:\/\//, '') : '') }));
  return [...read, ...saved.filter(l => l.kind === 'task'), ...saved.filter(l => l.kind !== 'task')]
    .map((row) => {
      const site = siteOf(row);
      return {
        ...row, site, note: row.note || site.name,
        status: linkStatuses.all[row.kind === 'task' ? row.label : statusId(row.url)],
      };
    });
});

/** Where a child's line starts: under its parent's icon, or at the sibling before it. */
function lineTop(stack, i) {
  let up = i - 1;
  while (up > 0 && stack[up].depth > stack[i].depth) up--;
  return up > 0 && stack[up].depth === stack[i].depth ? `${(i - up - 0.5) * -100}%` : '-10px';
}

const stacks = computed(() => stackRows(rows.value, key => linkStatuses.all[key]?.parent));

// How they stand — link-status.js. Tasks as a session's agent last read them;
// requests from GitLab, asked while the pane is open.
const ASK_EVERY_MS = 2 * 60 * 1000;
const problem = ref('');
const now = ref(Date.now());

async function refresh(force = false) {
  const path = props.projectPath;
  now.value = Date.now();
  if (!path) return;
  const res = await window.api.refreshLinkStatuses(path, { force }).catch(() => null);
  if (path === props.projectPath) problem.value = res?.problem || '';
}
defineExpose({ refresh });

let timer = null;
onMounted(() => { timer = setInterval(refresh, ASK_EVERY_MS); });
onBeforeUnmount(() => clearInterval(timer));
watch(() => linkStatuses.all, () => { now.value = Date.now(); });
watch(() => [props.projectPath, ...(tree.value?.links || [])].join('\n'), () => { problem.value = ''; refresh(); }, { immediate: true });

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
