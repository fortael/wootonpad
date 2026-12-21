// link-statuses.js — how tasks and merge requests stand, as last seen, for
// everything in the renderer that shows one. Main keeps them (link-status.js).

import { reactive } from 'vue';

/** @type {{ all: Record<string, { text?: string, state?: string, title?: string, at: number }> }} */
export const linkStatuses = reactive({ all: {} });

const api = typeof window === 'undefined' ? null : window.api;
if (api?.getLinkStatuses) {
  let told = false;
  api.onLinkStatusesChanged((all) => { told = true; linkStatuses.all = all || {}; });
  // Asked once; what was told meanwhile is newer.
  api.getLinkStatuses().then((all) => { if (!told) linkStatuses.all = all || {}; }).catch(() => {});
}
