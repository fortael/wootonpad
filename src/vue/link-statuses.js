// link-statuses.js — how tasks and merge requests stand, as last seen, for
// everything in the renderer that shows one. Main keeps them (link-status.js).

import { reactive } from 'vue';
import { taskStage } from './task-stage.js';

/** @type {{ all: Record<string, { text?: string, state?: string, title?: string, from?: string, into?: string, at: number }> }} */
export const linkStatuses = reactive({ all: {} });

const REQUEST_ICONS = { merged: 'git-merge', closed: 'git-pull-request-closed', draft: 'git-pull-request-draft' };
export const requestIcon = state => REQUEST_ICONS[state] || 'git-pull-request';

/** The color and the glyph a status is shown with: a request's by its state, a task's by its name. */
export const statusLook = (kind, status) => (kind === 'request'
  ? { tone: status?.state || '', icon: requestIcon(status?.state) } : taskStage(status));

const api = typeof window === 'undefined' ? null : window.api;
if (api?.getLinkStatuses) {
  let told = false;
  api.onLinkStatusesChanged((all) => { told = true; linkStatuses.all = all || {}; });
  // Asked once; what was told meanwhile is newer.
  api.getLinkStatuses().then((all) => { if (!told) linkStatuses.all = all || {}; }).catch(() => {});
}
