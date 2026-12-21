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

    <div v-for="row in rows" :key="row.url || row.label" class="sbx-work__row">
      <SbIcon :name="ICONS[row.kind]" :size="12" tone="muted" />
      <a v-if="row.url" class="sbx-worklink" :href="row.url" @click.prevent="open(row.url)">{{ row.label }}</a>
      <span v-else>{{ row.label }}</span>
      <span class="sbx-work__note" :title="row.url">{{ row.note }}</span>
      <button
        v-if="row.saved"
        type="button"
        class="sbx-work__drop"
        data-tooltip="Remove link"
        aria-label="Remove link"
        @click="change({ remove: [row.url] })"
      ><SbIcon name="x" :size="11" tone="muted" /></button>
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
    <p v-if="error" class="sbx-work__error">{{ error }}</p>
  </section>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { store } from '../store.js';
import SbIcon from './SbIcon.vue';
import TreeGlyphPicker from './TreeGlyphPicker.vue';
import { workOf } from '../../../work-links.js';

const props = defineProps({ projectPath: { type: String, default: '' } });

const ICONS = { task: 'square-check-big', request: 'git-pull-request', link: 'square-arrow-out-up-right' };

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
    note: t.url ? t.url.replace(/^https?:\/\//, '') : 'Set the Jira address in Settings → Integrations to open it',
  }));
  // A request the label names goes with the label, and has nothing to remove.
  const saved = links.map(l => ({ ...l, saved: !l.named, note: l.project || l.url.replace(/^https?:\/\//, '') }));
  return [...read, ...saved.filter(l => l.kind === 'task'), ...saved.filter(l => l.kind !== 'task')];
});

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
