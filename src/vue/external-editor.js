// Which editor a project's changes open in, for the two places that list them:
// the session side panel and the project page. The editors and the choice are
// main's — external-editors.js.

import { computed, reactive, ref, watch } from 'vue';

/**
 * Open a file by its full path in the editor chosen for the project it is in.
 * False when that is WootonPad itself, or the editor did not open.
 *
 * @param {string} path
 * @param {string[]} roots  the projects it may be in; trees can nest, so the
 *   deepest one that holds it counts
 */
export async function openInChosenEditor(path, roots) {
  const root = roots.map(r => r.replace(/\/$/, '')).filter(r => path.startsWith(`${r}/`))
    .sort((a, b) => b.length - a.length)[0];
  if (!root) return false;
  const known = await window.api.externalEditors?.(root).catch(() => null);
  if (!known?.editors.some(e => e.id === known.chosen)) return false;
  const res = await window.api.openInExternalEditor(root, known.chosen, path.slice(root.length + 1)).catch(() => null);
  return !!res?.ok;
}

/** @param {import('vue').Ref<string>} projectPath */
export function useExternalEditor(projectPath) {
  const editors = ref([]);
  const chosen = ref('none');
  const busy = ref(false);
  const editor = computed(() => editors.value.find(e => e.id === chosen.value) || null);

  watch(projectPath, async (path) => {
    if (!path) return;
    const res = await window.api.externalEditors?.(path).catch(() => null);
    if (!res || projectPath.value !== path) return;
    editors.value = res.editors;
    chosen.value = res.chosen;
  }, { immediate: true });

  function choose(id) {
    chosen.value = id;
    return window.api.chooseExternalEditor(projectPath.value, id);
  }

  /** Show `file` there, or everything that changed. Resolves to an error text, or ''. */
  async function open(file = null) {
    if (busy.value || !editor.value) return '';
    busy.value = true;
    try {
      const res = await window.api.openInExternalEditor(projectPath.value, editor.value.id, file);
      return res?.ok ? '' : (res?.error || 'The editor did not open');
    } finally {
      busy.value = false;
    }
  }

  return reactive({ editors, chosen, editor, busy, choose, open });
}
