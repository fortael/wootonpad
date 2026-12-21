// How a diff that has the room for two columns is drawn. One choice for the
// Projects tab and for a session's changes, remembered between runs.

import { ref } from 'vue';

export const DIFF_MODES = [
  { id: 'split', label: 'Side by side', title: 'Old version on the left, new on the right' },
  { id: 'unified', label: 'Line by line', title: 'One column: removed lines above the ones that replaced them' },
];

export const diffMode = ref(localStorage.getItem('pvDiffMode') === 'unified' ? 'unified' : 'split');

export function setDiffMode(mode) {
  diffMode.value = mode;
  localStorage.setItem('pvDiffMode', mode);
}

/** The read-only viewer for the mode picked, built into `el`. */
export function createDiffView(el, { oldContent, newContent, filePath }) {
  const create = diffMode.value === 'unified'
    ? window.createReadOnlyUnifiedMergeViewer
    : window.createReadOnlyMergeViewer;
  return create?.(el, oldContent, newContent, filePath) || null;
}
