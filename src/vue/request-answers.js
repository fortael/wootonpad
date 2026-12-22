// request-answers.js — merge requests, issues and commits in the answers of
// GitLab's and GitHub's servers. Two GitLab servers are read: one answers as the
// REST API does (`web_url`), one as GraphQL does (`webUrl`, lists in `nodes`).

import {
  jsonIn, isObject, line, nameOf, namesOf, listIn, webUrl, timeOf, plainText, words, factsOf, pillsOf, rowsCard,
} from './answer-read.js';

const STATES = {
  draft: ['Draft'], open: ['Open', 'doing'], opened: ['Open', 'doing'], merged: ['Merged', 'done'],
  closed: ['Closed', 'failed'], locked: ['Locked'],
};
const PIPELINES = {
  success: ['passed', 'done'], failed: ['failed', 'failed'], running: ['running', 'doing'],
  pending: ['pending', 'waiting'], created: ['pending', 'waiting'], preparing: ['pending', 'waiting'],
  waiting_for_resource: ['pending', 'waiting'], manual: ['waits for you', 'waiting'], scheduled: ['scheduled', 'waiting'],
  canceled: ['cancelled'], skipped: ['skipped'],
};
/** Why it cannot be merged yet, or that it can; the rest is not worth a word. */
const MERGE = {
  // GitLab
  mergeable: ['Ready to merge', 'done'], not_approved: ['Needs approval', 'waiting'],
  discussions_not_resolved: ['Open threads', 'waiting'], need_rebase: ['Needs a rebase', 'waiting'],
  requested_changes: ['Changes requested', 'waiting'], conflict: ['Conflicts', 'failed'],
  // GitHub
  clean: ['Ready to merge', 'done'], dirty: ['Conflicts', 'failed'], behind: ['Behind its base', 'waiting'],
  unstable: ['Checks not passed', 'waiting'], blocked: ['Merging is blocked', 'waiting'],
};
const known = (table, key) => {
  const name = String(key || '').toLowerCase();
  return Object.hasOwn(table, name) ? table[name] : undefined;
};

const stateOf = (node, open) => {
  const state = node.merged || node.merged_at || node.mergedAt ? 'merged' : node.state;
  return known(STATES, open && node.draft ? 'draft' : state) || [words(state)];
};
const isOpen = node => /^open/i.test(node.state || '');
/** "Draft:" is said by its state already. */
const titleOf = node => line(node.title).replace(/^(Draft|WIP):\s*/i, '');

function requestFrom(node, mark) {
  const url = webUrl(node.webUrl || node.web_url || node.html_url);
  const open = isOpen(node);
  const pipeline = node.pipelines?.nodes?.[0] || node.headPipeline || node.head_pipeline || node.pipeline;
  const ran = isObject(pipeline) && pipeline.status
    && (known(PIPELINES, pipeline.status) || [words(pipeline.status).toLowerCase()]);
  let pipelineUrl = '';
  if (ran) {
    pipelineUrl = webUrl(pipeline.web_url || pipeline.webUrl);
    if (!pipelineUrl && url && typeof pipeline.path === 'string') pipelineUrl = webUrl(new URL(pipeline.path, url).href);
  }
  const conflicts = node.conflicts || node.has_conflicts;
  return {
    ref: `${mark}${node.iid ?? node.number}`,
    url,
    title: titleOf(node),
    state: stateOf(node, open),
    pipeline: ran && [`Pipeline ${ran[0]}`, ran[1], pipelineUrl],
    merge: open ? (conflicts ? MERGE.conflict : known(MERGE, node.detailedMergeStatus || node.detailed_merge_status || node.mergeable_state)) : undefined,
    open,
    from: line(node.sourceBranch || node.source_branch || node.head?.ref),
    into: line(node.targetBranch || node.target_branch || node.base?.ref),
    author: nameOf(node.author || node.user),
    reviewers: node.reviewers || node.requested_reviewers,
    at: timeOf(node.updatedAt || node.updated_at || node.createdAt || node.created_at),
  };
}

function requestCard(node, mark) {
  const r = requestFrom(node, mark);
  const reviewers = Array.isArray(r.reviewers) || r.reviewers?.nodes
    ? namesOf(r.reviewers.nodes || r.reviewers) || 'nobody' : undefined;
  const files = Number(node.changed_files);
  const size = files ? `+${node.additions || 0} −${node.deletions || 0} in ${files} ${files === 1 ? 'file' : 'files'}` : undefined;
  return {
    ref: r.ref, url: r.url, title: r.title,
    pills: pillsOf([r.state, r.pipeline, r.merge]),
    facts: factsOf([['Author', r.author], ['Reviewers', reviewers], ['Changes', size]]),
    ...(r.from && r.into && { branches: [r.from, r.into] }),
    text: plainText(node.description || node.body || ''),
  };
}

function requestRow(node, mark) {
  const r = requestFrom(node, mark);
  return {
    ref: r.ref, url: r.url, title: r.title, by: r.author, at: r.at,
    // What asks for something to be done; a pipeline that passed does not.
    pills: pillsOf([
      r.open && r.merge?.[1] === 'failed' && r.merge,
      r.open && r.pipeline && r.pipeline[1] !== 'done' && r.pipeline,
      r.state,
    ]),
  };
}

const labelsOf = node => (Array.isArray(node.labels) ? node.labels : node.labels?.nodes || []).map(nameOf).filter(Boolean);

function issueCard(node) {
  return {
    ref: `#${node.iid ?? node.number}`, url: webUrl(node.webUrl || node.web_url || node.html_url), title: line(node.title),
    pills: pillsOf([stateOf(node), ...labelsOf(node).slice(0, 3).map(l => [l])]),
    facts: factsOf([
      ['Author', nameOf(node.author || node.user)],
      ['Assignee', namesOf(node.assignees?.nodes || node.assignees)],
      ['Milestone', nameOf(node.milestone)],
    ]),
    text: plainText(node.description || node.body || ''),
  };
}

function issueRow(node) {
  const card = issueCard(node);
  return {
    ref: card.ref, url: card.url, title: card.title,
    by: namesOf(node.assignees?.nodes || node.assignees) || nameOf(node.author || node.user),
    // In a list of open ones the state is not worth repeating.
    pills: [...labelsOf(node).slice(0, 2).map(l => [l]), ...(isOpen(node) ? [] : [stateOf(node)])],
    at: timeOf(node.updatedAt || node.updated_at || node.createdAt || node.created_at),
  };
}

function pipelineRow(node) {
  const said = known(PIPELINES, node.status) || [words(node.status)];
  return {
    ref: `#${node.iid ?? node.id}`, url: webUrl(node.web_url || node.webUrl), title: line(node.name || node.ref),
    pills: [[said[0][0].toUpperCase() + said[0].slice(1), said[1]]],
    at: timeOf(node.updated_at || node.created_at),
  };
}

function commitRow(node) {
  const said = node.commit || node;
  return {
    ref: line(node.sha || node.id).slice(0, 7), url: webUrl(node.html_url || node.web_url),
    title: line(String(node.title || said.message || '').split('\n')[0]),
    by: line(said.author?.name || node.author_name),
    at: timeOf(said.author?.date || node.authored_date || node.created_at),
  };
}

const CHECKS = { success: ['Passed', 'done'], failure: ['Failed', 'failed'], timed_out: ['Timed out', 'failed'], cancelled: ['Cancelled'], skipped: ['Skipped'], neutral: ['Neutral'], action_required: ['Waits for you', 'waiting'] };
const checkRow = node => ({
  title: line(node.name), url: webUrl(node.html_url || node.details_url),
  pills: [known(CHECKS, node.conclusion) || [words(node.conclusion || node.status), 'doing']],
});

const numbered = node => node.title && (node.iid ?? node.number) != null;
const isRequest = node => numbered(node)
  && ('sourceBranch' in node || 'source_branch' in node || 'head' in node || isObject(node.pull_request)
    || /\/(pull|merge_requests)\/\d+/.test(node.html_url || node.web_url || node.webUrl || ''));
const isCommit = node => (/^[0-9a-f]{40}$/.test(node.sha || node.id || '')) && (node.commit || node.title);

/**
 * @param {string} text
 * @param {'!'|'#'} mark  how the service writes the number of a request
 * @returns {import('./answer-read.js').Card|null}
 */
export function requestsIn(text, mark) {
  const root = jsonIn(text);
  if (!root) return null;
  // One of them has lists of its own: its pipelines, its commits.
  if (isRequest(root)) return requestCard(root, mark);
  if (numbered(root)) return issueCard(root);
  const checks = listIn(root, 'check_runs');
  if (!Array.isArray(root) && checks) return rowsCard(checks.map(checkRow), 'check');
  const list = listIn(root, 'mergeRequests', 'merge_requests', 'pull_requests', 'issues', 'pipelines', 'commits', 'items');
  if (!list?.length) return null;
  if (list.every(numbered)) {
    return rowsCard(list.map(n => (isRequest(n) ? requestRow(n, mark) : issueRow(n))),
      list.every(isRequest) ? (mark === '!' ? 'merge request' : 'pull request') : 'issue');
  }
  if (list.every(isCommit)) return rowsCard(list.map(commitRow), 'commit');
  if (list.every(n => n.status && n.ref && n.id)) return rowsCard(list.map(pipelineRow), 'pipeline');
  return null;
}
