// message-render.js — conversation blocks as DOM nodes.
//
// Lifted out of JsonlViewerApp.vue unchanged. It was the only place that knew
// how a thinking block, a tool call or a screenshot looks, and the SDK-backed
// session view needs exactly the same answers: same markup, same `jsonl-*`
// classes, same stylesheet. Two renderers would have drifted within a week.
//
// Everything here is pure — DOM in, DOM out, no component state — which is why
// it could move as-is. The transcript viewer reads these shapes out of a
// `.jsonl` on disk; an SDK session receives them live over `sdk-message`. They
// are the same shapes, so this is the same code.

import {
  truncateCommand, previewLine, findMentions, relativeTime, localCommandEnvelope,
} from './chat-text.js';
import { parseQuestions, questionTitle, NOTES_ONLY } from './ask-question.js';
import {
  isWootonTool, describeWootonCall, summarizeWootonResult, wootonResultText,
  wootonList, foundNothing, aboutProject, saysOnlyDone,
} from './wooton-tools.js';
import { wootonAnswer, emptyAnswer } from './wooton-answers.js';
import {
  isMemoryCall, describeMemoryCall, memoryReadText, memoryCallLines,
} from './memory-tools.js';
import { isServiceTool, describeMcpCall, parseMcpName, describeToolNames, readableResult } from './mcp-tools.js';
import { issuesIn } from './jira-issues.js';
import { taskStage } from './task-stage.js';
import { lettersIn, slackMessagesIn } from './message-lists.js';
import { calendarIn } from './calendar-events.js';
import { serviceAnswer } from './service-answers.js';
import { discoverUrl, kibanaBase } from './log-answers.js';
import { dueStatus, dueShortDate, daysUntil, localToday, weekday } from '../../todo-due.js';
import { patchOf, hunksOfCall, countLines, rowsOf } from './edit-diff.js';
import { store } from './store.js';
import { linkStatuses } from './link-statuses.js';
import { statusId } from '../../link-status.js';
import { LUCIDE } from './lucide-icons.js';
import { BUDDY_FACE } from './buddy-face.js';
import { isInterruptLine } from './turn-start.js';
import { agentEnvelope, launchedAgent, injectedText, compactSummary, finishedTask } from './agent-message.js';

// ── Helpers ───────────────────────────────────────────────────────
function escHtml(str) {
  return window.escapeHtml ? window.escapeHtml(str) : str;
}

function renderJsonlText(text) {
  if (window.marked) {
    // A tag is text here. Put aside as characters markdown leaves alone and
    // escaped after it: escaped before, one in code came out escaped twice.
    const marked = text.replace(/[\uE000\uE001]/g, '')
      .replace(/<(\/?[a-zA-Z][a-zA-Z0-9_-]*(?:\s[^>]*)?\/?)\>/g, '\uE000$1\uE001');
    return window.marked.parse(marked).replace(/\uE000/g, '&lt;').replace(/\uE001/g, '&gt;');
  }
  let html = escHtml(text);
  html = html.replace(/```(\w*)\n([\s\S]*?)```/g, '<pre class="jsonl-code-block"><code>$2</code></pre>');
  html = html.replace(/`([^`]+)`/g, '<code class="jsonl-inline-code">$1</code>');
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  return html;
}

function formatDuration(ms) {
  if (ms < 1000) return ms + 'ms';
  return (ms / 1000).toFixed(1) + 's';
}

function makeInlineContent(className, bodyContent) {
  const wrapper = document.createElement('div');
  wrapper.className = className;
  const body = document.createElement('pre');
  body.className = 'jsonl-tool-body';
  body.style.display = '';
  if (typeof bodyContent === 'string') {
    body.textContent = bodyContent;
  } else {
    try { body.textContent = JSON.stringify(bodyContent, null, 2); } catch { body.textContent = String(bodyContent); }
  }
  wrapper.appendChild(body);
  return wrapper;
}

// ── Fenced code, as a block worth looking at ──────────────────────
//
// A fence used to render as the browser's own `<pre>`: grey text on a grey
// slab, indistinguishable from the tool output above it and from the prose
// around it. It now gets a frame, the language it is in, colour from the
// language's own parser — see highlightCodeToHtml in codemirror-setup.js — and
// the one control anybody actually wants from a code block.
//
// Highlighting is best-effort: an unknown fence, an unparsable block or one
// too long to bother with renders plain inside the same frame.

const COPY_LABEL = 'Copy';
const COPIED_LABEL = 'Copied';

function copyCodeBlock(button) {
  const block = button.closest('.jsonl-code');
  const source = block?.querySelector('pre');
  if (!source) return;
  const label = button.querySelector('.jsonl-code__label') || button;
  navigator.clipboard?.writeText(source.textContent || '').then(() => {
    label.textContent = COPIED_LABEL;
    button.classList.add('is-done');
    clearTimeout(Number(button.dataset.copyTimer));
    button.dataset.copyTimer = String(setTimeout(() => {
      label.textContent = COPY_LABEL;
      button.classList.remove('is-done');
    }, 1400));
  }).catch(() => {
    label.textContent = 'Failed';
    setTimeout(() => { label.textContent = COPY_LABEL; }, 1400);
  });
}

/** Wrap every fenced block in `container`, colouring what can be coloured. */
function enhanceCodeBlocks(container) {
  if (!container) return container;
  for (const pre of container.querySelectorAll('pre')) {
    // Tool bodies are their own thing — the terminal, the diff — and they are
    // not markdown. Only what marked produced is touched.
    const code = pre.firstElementChild;
    if (!code || code.tagName !== 'CODE' || pre.parentElement?.classList.contains('jsonl-code')) continue;

    const declared = (code.className.match(/language-([\w+#.-]+)/) || [])[1] || '';
    const known = window.normalizeCodeLanguage?.(declared) || '';
    const html = window.highlightCodeToHtml?.(code.textContent, declared);
    if (html) code.innerHTML = html;

    const block = document.createElement('div');
    block.className = 'jsonl-code';
    const head = document.createElement('div');
    head.className = 'jsonl-code__head';
    head.innerHTML = '<span class="jsonl-code__lang">'
      + escHtml(known || declared || 'code')
      + '</span><button type="button" class="jsonl-code__copy" aria-label="Copy code">'
      + `<span class="jsonl-code__label">${COPY_LABEL}</span></button>`;

    pre.replaceWith(block);
    block.appendChild(head);
    block.appendChild(pre);
  }
  return container;
}

/** Markdown into an element, with its code blocks made into code blocks. */
function setRichText(el, text) {
  el.innerHTML = renderJsonlText(text);
  enhanceCodeBlocks(el);
  return el;
}

// ── Clicks, delegated ─────────────────────────────────────────────
//
// One listener for the whole renderer rather than a closure per node. Both of
// the things it handles sit inside a tool's body, and a folded body is kept as
// HTML and rebuilt when it is opened — see collapseToolBlock. A handler bound
// to the node itself does not survive that round trip; a rule matching on the
// class does.
function openLightbox(src, all = [src]) {
  if (!src) return;
  let at = Math.max(0, all.indexOf(src));
  const overlay = document.createElement('div');
  overlay.className = 'jsonl-screenshot-fullscreen';
  const full = document.createElement('img');
  full.src = src;
  overlay.appendChild(full);
  const onKey = (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step && event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (!step) { close(); return; }
    at = (at + step + all.length) % all.length;
    full.src = all[at];
  };
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey, true); };
  overlay.onclick = close;
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(overlay);
}

function onRendererClick(event) {
  const target = event.target;
  if (!target?.closest) return;

  const copy = target.closest('.jsonl-code__copy');
  if (copy) {
    copyCodeBlock(copy);
    return;
  }

  const shot = target.closest('.jsonl-tool-shot');
  if (shot) {
    const all = shotsOf(shot.closest('.jsonl-tool-block'));
    openLightbox(all[Number(shot.dataset.shot)], all);
    return;
  }

  // A WootonPad tool card's two controls — see renderWootonCard.
  const wtoolToggle = target.closest('.sbx-wtool__toggle');
  if (wtoolToggle) {
    toggleWootonResult(wtoolToggle);
    return;
  }
  const wtoolMore = target.closest('.sbx-wtool__more');
  if (wtoolMore) {
    expandWootonSubjects(wtoolMore);
    return;
  }

  // One call of several in a card — see joinCards. Its link still opens.
  const named = target.closest('.jsonl-mention');
  const rowHead = !named && target.closest('.sbx-wtool.is-row > .sbx-wtool__head');
  if (rowHead) {
    if (!target.closest('a')) openRow(rowHead.parentElement);
    return;
  }
  const allRows = target.closest('.sbx-wlist__all');
  if (allRows) {
    allRows.parentElement.querySelector(':scope > .is-cut')?.remove();
    for (const row of allRows.parentElement.children) row.hidden = false;
    allRows.remove();
    return;
  }
  const showCall = target.closest('.sbx-wtool__showcall');
  if (showCall) {
    toggleCardCall(showCall.parentElement);
    return;
  }

  // A card's header, or the chevron on it: the call behind the words.
  const cardHead = !named && target.closest('.sbx-wtool__head.is-openable');
  if (cardHead) {
    toggleCardCall(cardHead.parentElement);
    return;
  }

  // A session and a project are the app's own objects: unlike `@path`, which
  // only means something relative to the session it was written in, these name
  // the same thing from anywhere, so they are opened here rather than by the
  // view. Called through the renderer bridge and defensively — a transcript can
  // be painted in a window that has no router wired up yet.
  const mention = named;
  if (mention) {
    const session = mention.dataset.mentionSession;
    if (session) {
      window.__sb?.openSessionById?.(session);
      return;
    }
    const project = mention.dataset.mentionProject;
    if (project) {
      window.__sb?.openProjectByPath?.(project);
      return;
    }
  }

  const agentHead = target.closest('.sbx-agentmsg__head');
  if (agentHead && !target.closest('.sbx-agent-open')) {
    const open = agentHead.getAttribute('aria-expanded') !== 'true';
    agentHead.setAttribute('aria-expanded', String(open));
    agentHead.nextElementSibling.hidden = !open;
    return;
  }

  // makeCollapsible's own header: the body is its next sibling.
  const toggle = target.closest('.jsonl-toggle');
  if (toggle) {
    const body = toggle.nextElementSibling;
    if (body?.classList.contains('jsonl-tool-body')) {
      const showing = body.style.display !== 'none';
      body.style.display = showing ? 'none' : '';
      toggle.classList.toggle('expanded', !showing);
    }
    return;
  }

  const img = target.closest('.jsonl-clickable-img');
  if (img) openLightbox(img.getAttribute('src'));
}

if (typeof document !== 'undefined' && !document.__jsonlClickDelegate) {
  document.__jsonlClickDelegate = true;
  document.addEventListener('click', onRendererClick);
}

function makeCollapsible(className, headerText, bodyContent, startExpanded) {
  const wrapper = document.createElement('div');
  wrapper.className = className;
  const header = document.createElement('div');
  header.className = 'jsonl-toggle' + (startExpanded ? ' expanded' : '');
  header.textContent = headerText;
  const body = document.createElement('pre');
  body.className = 'jsonl-tool-body';
  // Inline, so the open/closed state is part of the markup and survives a
  // fold-and-rebuild.
  body.style.display = startExpanded ? '' : 'none';
  if (typeof bodyContent === 'string') {
    body.textContent = bodyContent;
  } else {
    try { body.textContent = JSON.stringify(bodyContent, null, 2); } catch { body.textContent = String(bodyContent); }
  }
  wrapper.appendChild(header);
  wrapper.appendChild(body);
  return wrapper;
}

function toolBlock(icon, label, summary, content) {
  const el = document.createElement('div');
  el.className = 'jsonl-tool-block';
  const header = document.createElement('div');
  header.className = 'jsonl-tool-header';
  header.innerHTML = '<span class="jsonl-tool-icon"></span>'
    + '<span class="jsonl-tool-name">' + escHtml(label) + '</span>'
    + (summary ? '<span class="jsonl-tool-summary">' + summary + '</span>' : '');
  header.firstChild.append(makeIcon(icon, 14));
  el.appendChild(header);
  if (content) {
    const body = document.createElement('div');
    body.className = 'jsonl-tool-content';
    if (typeof content === 'string') {
      body.innerHTML = content;
    } else {
      body.appendChild(content);
    }
    el.appendChild(body);
  }
  return el;
}

// ── Folding ───────────────────────────────────────────────────────
//
// A folded body is taken out of the document, not hidden inside it. `display:
// none` costs nothing to lay out, but the nodes and their text stay in the
// tree, and in a chat almost every tool call is folded: measured on one
// 418-message session, 60 folded blocks were holding 240 nodes and ~172 KB of
// text that nothing was going to look at. What is kept instead is the markup
// that produced them, as one string, and the body is built back from it when
// the row is opened.
//
// The cost is that handlers bound to nodes inside a body do not survive the
// round trip, which is why the two that exist are delegated — see
// onRendererClick. Anything new inside a tool body has to go the same way.
//
/** @type {WeakMap<HTMLElement, { html: string }>} the markup of a folded body */
const foldedBodies = new WeakMap();

function stashToolBody(el, body) {
  foldedBodies.set(el, { html: body.innerHTML });
  body.remove();
  el.classList.remove('is-open');
}

function unstashToolBody(el, folded) {
  const body = document.createElement('div');
  body.className = 'jsonl-tool-content';
  body.innerHTML = folded.html;
  el.appendChild(body);
  foldedBodies.delete(el);
  el.classList.add('is-open');
  return body;
}

/**
 * Fold a tool block's body away and make its header the toggle.
 *
 * The transcript viewer leaves calls open — it is a document you read top to
 * bottom. A chat is not: a turn that touched nine files would be nine screens
 * of diff between two sentences, so there the call is a line you can open.
 * Tools that render as a single line (Read, Glob) have no body and stay as
 * they are; folding a header with nothing behind it is a lie.
 */
function collapseToolBlock(el) {
  // A block that asked for it stays open — see the AskUserQuestion renderer.
  if (el.dataset?.keepOpen) return el;
  const header = el.querySelector('.jsonl-tool-header');
  const body = el.querySelector('.jsonl-tool-content');
  if (!header || !body || body.parentNode !== el) return el;

  el.classList.add('jsonl-tool-block--foldable');
  stashToolBody(el, body);
  header.onclick = (event) => {
    if (event.target.closest?.('.jsonl-tool-shots')) return;
    const folded = foldedBodies.get(el);
    if (folded) unstashToolBody(el, folded);
    else {
      const open = el.querySelector('.jsonl-tool-content');
      if (open) stashToolBody(el, open);
    }
  };
  return el;
}

/**
 * Write into a tool's body, open or folded.
 *
 * A result arrives seconds after its call and by then the row is folded, so
 * this is the normal path rather than the exception: the markup is parsed into
 * a scratch node, `fn` appends to that, and what comes out replaces the stash.
 * Synchronous on purpose — `fn` must be done appending when it returns.
 */
function withToolContent(toolEl, fn) {
  const folded = foldedBodies.get(toolEl);
  if (!folded) return fn(toolContent(toolEl));
  const scratch = document.createElement('div');
  scratch.innerHTML = folded.html;
  const out = fn(scratch);
  folded.html = scratch.innerHTML;
  return out;
}

function shortPath(p) {
  return (p || '').split('/').slice(-3).join('/');
}

/** SbIcon.vue's <svg>, built by hand — this renderer has no Vue to mount. */
function makeIcon(name, size = 13) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'sb-icon');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.75');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = LUCIDE[name] || '';
  return svg;
}

/** Buddy's own mark: pixels, so filled where the icons are drawn in lines. */
function makeBuddyFace() {
  const svg = makeIcon('');
  svg.setAttribute('viewBox', BUDDY_FACE.viewBox);
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('stroke', 'none');
  svg.innerHTML = `<path d="${BUDDY_FACE.path}" />`;
  return svg;
}

/** A cloud with two bubbles under it. Lucide has no such glyph. */
const THOUGHT_CLOUD = '<svg class="sb-icon jsonl-thinking-cloud" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
  + ' stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M17.5 16H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/><circle cx="7" cy="19.5" r="1.5"/><circle cx="3" cy="22" r=".75"/></svg>';

/**
 * A thinking block, with the first line of the reasoning in its header.
 *
 * Folded, because a turn's reasoning is longer than its answer — but not
 * anonymous. A row reading only "Thinking" is a row nobody opens, and the
 * reasoning is the half of a turn you most want while it is still running:
 * it is where you find out Claude has misread the task, early enough to stop it.
 */
function makeThinking(text, startExpanded) {
  const el = makeCollapsible('jsonl-thinking', 'Thinking', text, !!startExpanded);
  const header = el.querySelector('.jsonl-toggle');
  const preview = previewLine(text, 140);
  if (header) {
    header.innerHTML = THOUGHT_CLOUD + '<span class="jsonl-thinking-label">Thinking</span>'
      + (preview ? '<span class="jsonl-thinking-preview">' + escHtml(preview) + '</span>' : '');
  }
  return el;
}

// ── AskUserQuestion, as a record ──────────────────────────────────
//
// The tool *is* the dialog — there is nothing to permit, the input carries the
// questions and the answers go back as `updatedInput` (see ask-question.js). So
// in the transcript it is drawn as the dialog too, with RequestDialog.vue's own
// markup and classes rather than a folded row with a JSON blob behind it: the
// one exchange in a session that was a conversation should not be the one that
// reads like plumbing.
//
// Read-only. Nothing here is a control: the options are what was on offer, and
// the interactive copy only exists while the session is actually stopped on the
// question.

/** The answer for one question, as the CLI records it: labels, or free text. */
function answerFor(input, question) {
  const answers = (input && typeof input.answers === 'object' && input.answers) || {};
  const annotations = (input && typeof input.annotations === 'object' && input.annotations) || {};
  const answer = typeof answers[question.id] === 'string' ? answers[question.id] : '';
  const notes = typeof annotations[question.id]?.notes === 'string' ? annotations[question.id].notes : '';
  return {
    // Multi-select joins its labels with a comma, which is the form the CLI
    // parses back apart — so picks are matched one label at a time.
    picked: new Set(answer === NOTES_ONLY ? [] : answer.split(',').map(s => s.trim()).filter(Boolean)),
    spoken: answer === NOTES_ONLY ? notes : [answer, notes].filter(Boolean).join(' — '),
  };
}

function renderAskRecord(input) {
  const questions = parseQuestions(input);
  if (!questions.length) return null;

  const el = document.createElement('div');
  el.className = 'sbx-req sbx-req--ask sbx-req--record is-wide';
  el.dataset.keepOpen = '1';

  const head = document.createElement('div');
  head.className = 'sbx-req__head';
  head.appendChild(makeIcon('message-square', 13));
  const heading = document.createElement('span');
  heading.className = 'sbx-req__q';
  heading.textContent = questionTitle(input) || 'Claude asked';
  head.appendChild(heading);
  if (questions.length > 1) {
    const count = document.createElement('span');
    count.className = 'sbx-req__count';
    count.textContent = `${questions.length} questions`;
    head.appendChild(count);
  }
  el.appendChild(head);

  const body = document.createElement('div');
  body.className = 'sbx-req__body';

  for (const question of questions) {
    const { picked, spoken } = answerFor(input, question);
    const block = document.createElement('div');
    block.className = 'sbx-req__record-q';

    const asked = document.createElement('div');
    asked.className = 'sbx-req__record-question';
    asked.textContent = question.question;
    block.appendChild(asked);

    if (question.description) {
      const desc = document.createElement('p');
      desc.className = 'sbx-req__desc';
      desc.textContent = question.description;
      block.appendChild(desc);
    }

    if (question.options.length) {
      const list = document.createElement('div');
      list.className = 'sbx-req__options';
      question.options.forEach((option, i) => {
        const row = document.createElement('div');
        row.className = 'sbx-req__option' + (picked.has(option.label) ? ' is-picked' : '');

        const key = document.createElement('kbd');
        key.className = 'sbx-req__key';
        key.textContent = String(i + 1);
        row.appendChild(key);

        const bodyEl = document.createElement('span');
        bodyEl.className = 'sbx-req__option-body';
        const label = document.createElement('span');
        label.className = 'sbx-req__option-label';
        label.textContent = option.label;
        bodyEl.appendChild(label);
        if (option.description) {
          const sub = document.createElement('span');
          sub.className = 'sbx-req__option-desc';
          sub.textContent = option.description;
          bodyEl.appendChild(sub);
        }
        row.appendChild(bodyEl);

        if (picked.has(option.label)) {
          const tick = makeIcon('check', 12);
          tick.classList.add('sbx-req__tick');
          row.appendChild(tick);
        }
        list.appendChild(row);
      });
      block.appendChild(list);
    }

    // What was actually said, quoted under the question it answers. A free-text
    // or number question has no option to mark, so this is all there is.
    if (spoken) {
      const quote = document.createElement('blockquote');
      quote.className = 'sbx-req__answer';
      quote.textContent = spoken;
      block.appendChild(quote);
    }

    body.appendChild(block);
  }

  el.appendChild(body);
  return el;
}

/** Did the recorded input already carry its answers? Then the result repeats them. */
function askIsAnswered(input) {
  const answers = input && typeof input === 'object' ? input.answers : null;
  return !!answers && typeof answers === 'object' && Object.keys(answers).length > 0;
}

// ── Mentions ──────────────────────────────────────────────────────

/** Inside these, a `/` or an `@` was quoted on purpose. */
const MENTION_SKIP = new Set(['CODE', 'PRE', 'A', 'SCRIPT', 'STYLE', 'BUTTON']);

/**
 * The kinds an answer is decorated for, as opposed to a question.
 *
 * `@path` and `/command` in Claude's prose are not references — the path is
 * already a tool call two rows down, and the sentence is not the way to it. A
 * session id and a project path are: they name something absolute, they are
 * the only way to reach it from here, and an answer that says which session it
 * took this from is saying exactly the thing worth clicking.
 */
const ABSOLUTE_KINDS = new Set(['session', 'project']);

/**
 * The avatar a session wears in the sidebar, as DOM: its project's picture or
 * monogram, or — for a group session — the members' monograms tiled, the same
 * fingerprint GroupAvatar.vue draws.
 */
function makeSessionMark(info) {
  const mark = document.createElement('span');
  mark.setAttribute('aria-hidden', 'true');
  const paths = (info.groupProjects || []).slice(0, 4);
  if (paths.length) {
    mark.className = `jsonl-mention__mark jsonl-mention__mark--group is-${paths.length}`;
    for (const path of paths) mark.appendChild(monogram(path));
    return mark;
  }
  mark.className = 'jsonl-mention__mark';
  if (info.avatarUrl) {
    const img = document.createElement('img');
    img.src = info.avatarUrl;
    img.alt = '';
    mark.appendChild(img);
    return mark;
  }
  mark.appendChild(monogram(info.projectPath));
  return mark;
}

function monogram(path) {
  const avatar = window.getProjectAvatar?.(path) || { initials: '?', color: 'var(--gray-500)' };
  const tile = document.createElement('span');
  tile.className = 'jsonl-mention__tile';
  tile.textContent = avatar.initials;
  tile.style.background = avatar.color;
  return tile;
}

function makeMentionChip(mention, raw) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'jsonl-mention jsonl-mention--' + mention.kind;
  el.textContent = raw;
  if (mention.kind === 'file') {
    el.dataset.mentionFile = mention.value;
    el.title = mention.value;
  } else if (mention.kind === 'session') {
    el.dataset.mentionSession = mention.value;
    el.title = `Session ${mention.value}`;
    // A bare UUID mid-sentence is 36 characters of noise that nobody reads and
    // nobody recognises. A session the app knows is drawn the way the sidebar
    // draws it — its avatar and its title — with the short id after it in
    // brackets, so the chip still says exactly which one. One it does not know
    // (deleted, or another account's) falls back to the short id alone.
    const short = mention.value.slice(0, 8);
    const info = window.sbSessionInfo?.(mention.value);
    if (info?.title) {
      const title = document.createElement('span');
      title.className = 'jsonl-mention__title';
      title.textContent = info.title;
      const id = document.createElement('span');
      id.className = 'jsonl-mention__id';
      id.textContent = `(${short})`;
      el.replaceChildren(makeSessionMark(info), title, id);
      el.classList.add('jsonl-mention--named');
      el.title = `${info.title}\nSession ${mention.value}`;
    } else {
      el.textContent = short;
    }
  } else if (mention.kind === 'project') {
    el.dataset.mentionProject = mention.value;
    el.title = mention.value;
    // Same reasoning as the file chip's, taken one step further: the folder is
    // what names a project, and the path above it is the same for all of them.
    el.textContent = mention.value.split('/').filter(Boolean).pop() || mention.value;
  } else {
    el.dataset.mentionCommand = mention.value;
    el.title = `/${mention.value}`;
  }
  return el;
}

/**
 * Turn `@path` and a leading `/command` in a message the user wrote into chips.
 *
 * Walks the text nodes of the already-rendered markdown rather than the source:
 * rewriting the HTML string would match inside tags and attributes, and a path
 * inside a code span is quoted deliberately. The click on the first two is not
 * handled here — the chips carry `data-mention-file` / `data-mention-command`
 * and the view that owns a session listens for them, because only it knows
 * which project a relative path is relative to. `data-mention-session` and
 * `data-mention-project` name something absolute, so onRendererClick above
 * opens those itself.
 *
 * @param {ParentNode|null} root
 * @param {Set<string>} [only] the kinds to decorate, when not all of them —
 *        see ABSOLUTE_KINDS for the one caller that narrows it.
 */
function decorateMentions(root, only) {
  if (!root) return root;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      for (let p = node.parentNode; p && p !== root; p = p.parentNode) {
        if (MENTION_SKIP.has(p.nodeName)) return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const targets = [];
  while (walker.nextNode()) targets.push(walker.currentNode);

  for (const node of targets) {
    const text = node.nodeValue;
    // A short id resolves to a session only where session chips are wanted,
    // and only against sessions the app knows — see findMentions.
    const opts = (!only || only.has('session')) && window.sbSessionByPrefix
      ? { resolveShortSession: window.sbSessionByPrefix }
      : {};
    const mentions = only
      ? findMentions(text, opts).filter((m) => only.has(m.kind))
      : findMentions(text, opts);
    if (!mentions.length) continue;
    const frag = document.createDocumentFragment();
    let at = 0;
    for (const mention of mentions) {
      if (mention.index < at) continue;               // overlapped a previous one
      if (mention.index > at) frag.appendChild(document.createTextNode(text.slice(at, mention.index)));
      at = mention.index + mention.length;
      frag.appendChild(makeMentionChip(mention, text.slice(mention.index, at)));
    }
    if (at < text.length) frag.appendChild(document.createTextNode(text.slice(at)));
    node.parentNode.replaceChild(frag, node);
  }
  return root;
}

// ── WootonPad's own tools, as cards ───────────────────────────────
//
// The Chat tab's assistant manages the workspace through `mcp__wooton__*` calls
// (wooton-mcp.js). Drawn as tool rows they were a name and a JSON blob, and
// what a reader wants from one is not its arguments but its subject: which
// projects and which sessions, and what was done to them. So each call is a
// card of its own, the way the AskUserQuestion record is — it breaks out of the
// run of calls, names the act, and puts the projects and sessions it touched on
// the card as the same chips the prose uses.
//
// What came back is merged in when it lands. A list call names nothing in its
// input; it is the `@session:` / `@project:` refs in its answer that say what it
// looked at — see summarizeWootonResult.
//
// The card is never folded (`keepOpen`), and its two controls are delegated —
// see onRendererClick — like everything else inside a tool block.

/** Chips shown before the rest go behind "+ N more". */
const WTOOL_CHIP_CAP = 6;
/** A result with more rows than this is folded behind a toggle. */
const WTOOL_FOLD_LINES = 6;
/** Fewer subjects than this are their own tally — the chips already say it. */
const WTOOL_TALLY_FROM = 3;
/** The header's right-hand run, in order. */
const WTOOL_TAIL = ['sbx-wtool__tally', 'sbx-wtool__took', 'sbx-wtool__status', 'sbx-wtool__open'];

function wtoolPart(tag, className, text) {
  const el = document.createElement(tag);
  el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

function wtoolHead(card) {
  return card.querySelector(':scope > .sbx-wtool__head');
}

/** One of the header's right-hand spans, created in its place on first use. */
function wtoolSlot(card, cls) {
  const head = wtoolHead(card);
  if (!head) return null;
  const found = head.querySelector(`:scope > .${cls}`);
  if (found) return found;
  const el = wtoolPart('span', cls);
  const next = WTOOL_TAIL.slice(WTOOL_TAIL.indexOf(cls) + 1)
    .map(c => head.querySelector(`:scope > .${c}`))
    .find(Boolean);
  head.insertBefore(el, next || null);
  return el;
}

/** A mention chip with a mark in front — the label is split out so it alone is cut short. */
function wtoolChip(chip, mark) {
  const label = wtoolPart('span', 'sbx-wtool__chip-label', chip.textContent);
  chip.replaceChildren(mark, label);
  chip.classList.add('sbx-wtool__chip');
  return chip;
}

/** A project, with the monogram it wears everywhere else in the app. */
function makeProjectSubject(path) {
  const chip = makeMentionChip({ kind: 'project', value: path }, path);
  const avatar = window.getProjectAvatar?.(path) || { initials: '?', color: 'var(--gray-500)' };
  const mark = wtoolPart('span', 'sbx-wtool__avatar', avatar.initials);
  mark.style.background = avatar.color;
  mark.setAttribute('aria-hidden', 'true');
  return wtoolChip(chip, mark);
}

/** A session, by its short id — and by its title in the tooltip, when a row quoted one. */
function makeSessionSubject(id, title) {
  const chip = makeMentionChip({ kind: 'session', value: id }, `@session:${id}`);
  // A session the app knows already carries its avatar and title; the card
  // only needs to mark it as one of its chips.
  if (chip.classList.contains('jsonl-mention--named')) {
    chip.classList.add('sbx-wtool__chip');
    return chip;
  }
  if (title) chip.title = `${title} — session ${id}`;
  const mark = makeIcon('message-square', 11);
  mark.classList.add('sbx-wtool__glyph');
  return wtoolChip(chip, mark);
}

function subjectKey(chip) {
  return chip.dataset.mentionProject
    ? `p:${chip.dataset.mentionProject}`
    : `s:${String(chip.dataset.mentionSession || '').toLowerCase()}`;
}

const plural = (n, word) => (n ? `${n} ${word}${n === 1 ? '' : 's'}` : '');

/**
 * Cap the chips, and say how many there are in the header once that is more
 * than the chips themselves make obvious.
 *
 * One past the cap is shown rather than hidden: a "+ 1 more" button takes the
 * room the chip would have.
 */
function layoutWootonSubjects(card, row) {
  const chips = Array.from(row.querySelectorAll(':scope > .sbx-wtool__chip'));
  const open = row.classList.contains('is-expanded') || chips.length <= WTOOL_CHIP_CAP + 1;
  chips.forEach((chip, i) => { chip.hidden = !open && i >= WTOOL_CHIP_CAP; });

  let more = row.querySelector(':scope > .sbx-wtool__more');
  if (open) {
    more?.remove();
  } else {
    if (!more) {
      more = wtoolPart('button', 'sbx-wtool__more');
      more.type = 'button';
    }
    more.textContent = `+ ${chips.length - WTOOL_CHIP_CAP} more`;
    row.appendChild(more);
  }

  if (chips.length < WTOOL_TALLY_FROM) {
    wtoolHead(card)?.querySelector(':scope > .sbx-wtool__tally')?.remove();
    return;
  }
  const projects = chips.filter(chip => chip.dataset.mentionProject).length;
  const tally = wtoolSlot(card, 'sbx-wtool__tally');
  if (tally) {
    tally.textContent = [plural(projects, 'project'), plural(chips.length - projects, 'session')]
      .filter(Boolean).join(' · ');
  }
}

const headSubject = card => wtoolHead(card)?.querySelector(':scope > .sbx-wtool__chip');

/** What a call was about, when that is one thing: named in the header itself. */
function setHeadSubject(card, chip) {
  chip.classList.add('sbx-wtool__about');
  wtoolHead(card).querySelector('.sbx-wtool__verb').after(chip);
}

/**
 * Add projects and sessions to the card's subject row, each once. The one in
 * the header is not repeated.
 *
 *
 * Projects before sessions, whichever arrived first: a result that names the
 * project a session was started in is still read project-then-session.
 */
function addWootonSubjects(card, projects = [], sessions = [], titles = {}) {
  const inHead = headSubject(card);
  if (inHead) {
    const key = subjectKey(inHead);
    projects = projects.filter(path => `p:${path}` !== key);
    sessions = sessions.filter(id => `s:${id.toLowerCase()}` !== key);
  }
  let row = card.querySelector(':scope > .sbx-wtool__subjects');
  if (!row) {
    if (!projects.length && !sessions.length) return;
    row = wtoolPart('div', 'sbx-wtool__subjects');
    wtoolHead(card)?.after(row);
  }

  const have = new Map(
    Array.from(row.querySelectorAll(':scope > .sbx-wtool__chip')).map(chip => [subjectKey(chip), chip]),
  );
  const more = row.querySelector(':scope > .sbx-wtool__more');
  const firstSession = row.querySelector(':scope > .jsonl-mention--session');

  for (const path of projects) {
    if (have.has(`p:${path}`)) continue;
    const chip = makeProjectSubject(path);
    row.insertBefore(chip, firstSession || more);
    have.set(`p:${path}`, chip);
  }
  for (const id of sessions) {
    const key = `s:${id.toLowerCase()}`;
    const known = have.get(key);
    if (known) {
      // The input named it by id; the answer may be the first to say its title.
      if (titles[id] && !known.disabled) known.title = `${titles[id]} — session ${id}`;
      continue;
    }
    const chip = makeSessionSubject(id, titles[id]);
    row.insertBefore(chip, more);
    have.set(key, chip);
  }

  layoutWootonSubjects(card, row);
}

function expandWootonSubjects(button) {
  const row = button.closest('.sbx-wtool__subjects');
  const card = button.closest('.sbx-wtool');
  if (!row || !card) return;
  row.classList.add('is-expanded');
  layoutWootonSubjects(card, row);
}

/** A deleted session's chip opens nothing any more, so it stops being a button. */
function markSessionsGone(card) {
  for (const chip of card.querySelectorAll(':scope > :is(.sbx-wtool__subjects, .sbx-wtool__head) > .jsonl-mention--session')) {
    chip.classList.add('is-gone');
    chip.disabled = true;
    chip.title = `Deleted — session ${chip.dataset.mentionSession}`;
  }
}

// ── A list of sessions or projects ────────────────────────────────

/** Rows drawn before the rest go behind a button. */
const LIST_ROWS = 8;

/** Text with the words that were searched for picked out. */
function markWords(el, text, words) {
  const any = words.filter(Boolean).sort((a, b) => b.length - a.length)
    .map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  if (!any) { el.append(text); return; }
  text.split(new RegExp(`(${any})`, 'gi')).forEach((piece, i) => {
    if (piece) el.append(i % 2 ? wtoolPart('mark', '', piece) : piece);
  });
}

/** Whose a row is: the avatar it wears in the sidebar. */
function listMark(row, projects) {
  const info = row.kind === 'session' && window.sbSessionInfo?.(row.id);
  if (info) return makeSessionMark(info);
  if (row.paths?.length) return makeSessionMark({ groupProjects: row.paths });
  // A session the app does not know is told only by its project's name.
  const path = row.path || projects.find(p => p.split('/').pop() === row.project) || row.project || '';
  return makeSessionMark({ projectPath: path });
}

/** A project of a group: its folder's name, which opens it. */
function makeMemberName(path) {
  const el = makeMentionChip({ kind: 'project', value: path }, path);
  el.className = 'jsonl-mention sbx-wlist__member';
  return el;
}

/** What a row is called, and a way to it when there is one. */
function rowTitle(row) {
  let el;
  if (row.url) {
    el = wtoolPart('a', 'sbx-wlist__title is-link', row.title);
    el.href = row.url;
    el.target = '_blank';
    el.rel = 'noopener';
    el.title = row.url;
    el.append(makeIcon('square-arrow-out-up-right', 10));
    return el;
  }
  const opens = row.kind === 'session' || row.kind === 'project';
  el = opens ? makeMentionChip({ kind: row.kind, value: row.id || row.path }, '') : wtoolPart('span', '');
  el.className = opens ? 'jsonl-mention sbx-wlist__title' : `sbx-wlist__title is-plain${row.code ? ' is-code' : ''}`;
  el.title = row.kind === 'session' ? `${row.title}\nSession ${row.id}` : row.path || row.title;
  el.replaceChildren();
  markWords(el, row.title, row.marks);
  return el;
}

/** How much of a limit is spent, in the colour it earns. */
function makeMeter({ percent, title }) {
  const el = wtoolPart('span', `sbx-wlist__meter${percent >= 90 ? ' is-high' : percent >= 70 ? ' is-near' : ''}`);
  el.setAttribute('role', 'meter');
  el.setAttribute('aria-label', title);
  el.setAttribute('aria-valuenow', String(percent));
  const fill = wtoolPart('span', '');
  fill.style.width = `${Math.min(100, percent)}%`;
  el.append(fill);
  return el;
}

function rowMark(row, projects) {
  if (!row.icon && !row.letter) return listMark(row, projects);
  const el = wtoolPart('span', `sbx-wlist__icon${row.tone ? ` is-${row.tone}` : ''}`, row.letter);
  if (row.icon) el.append(makeIcon(row.icon, 14));
  return el;
}

function listRow(row, columns, projects) {
  const el = wtoolPart('div', 'sbx-wlist__row');
  el.classList.toggle('is-nested', !!row.nested);
  el.classList.toggle('is-quiet', !!row.archived);
  if (row.section) {
    el.classList.add('is-section');
    el.append(wtoolPart('span', 'sbx-wlist__section', row.title));
    return el;
  }
  el.classList.toggle('is-item', !!row.indent);
  el.classList.toggle('is-done', !!row.done);
  el.classList.toggle('is-late', !!row.late);
  const main = wtoolPart('span', 'sbx-wlist__main');
  const title = rowTitle(row);
  main.append(title);
  const known = linkStatuses.all[row.kind === 'task' ? row.key : row.url && statusId(row.url)];
  const kept = known?.text ? known : { ...row.seen, title: known?.title };
  if (kept?.title) main.append(wtoolPart('span', 'sbx-wlist__name', kept.title));
  if (kept?.text) {
    const pill = row.kind === 'task' ? taskPill(kept) : wtoolPart('span', `sbx-issue__status${kept.state ? ` is-${kept.state}` : ''}`, kept.text);
    if (kept.at) pill.title = `Last seen ${relativeTime(kept.at, Date.now())}`;
    main.append(pill);
  }
  if (row.percent != null) main.append(makeMeter(row));
  if (row.state) {
    main.append(row.state === 'waiting'
      ? wtoolPart('span', 'sbx-issue__status is-waiting', 'waiting for you')
      : wtoolPart('span', 'sbx-issue__status is-doing', 'running'));
  }
  if (row.archived) main.append(wtoolPart('span', 'sbx-wlist__tag', 'archived'));
  if (row.branch) main.append(wtoolPart('code', 'sbx-wlist__branch', row.branch));
  if (row.paths?.length) main.append(...row.paths.map(path => makeMemberName(path)));
  if (row.notes.length) {
    const note = wtoolPart('span', 'sbx-wlist__note', row.notes.join(' · '));
    note.title = note.textContent;
    main.append(note);
  }
  el.append(row.kind === 'rest' ? wtoolPart('span', 'sbx-wlist__icon') : rowMark(row, projects), main, ...columns.map(key => wtoolPart('span', `sbx-wlist__cell is-${key}`, row.cells[key] || '')));
  if (row.snippet) {
    const snippet = wtoolPart('div', `sbx-wlist__snippet${row.wrap ? ' is-whole' : ''}`);
    snippet.title = row.snippet;
    markWords(snippet, row.snippet, row.marks);
    el.append(snippet);
  }
  return el;
}

function putListBox(card, box) {
  card.querySelector(':scope > .sbx-wlist')?.remove();
  (card.querySelector(':scope > .sbx-wtool__call') || wtoolHead(card)).after(box);
}

/**
 * Sessions and projects as rows of one table: whose, what, and each fact in a
 * column of its own, so the eye can go down any of them. See wootonList.
 */
function renderWootonList(card, { rows, columns, more, noun, content }) {
  const box = wtoolPart('div', 'sbx-wlist');
  const kind = rows[0]?.kind;
  const counted = noun ? rows.filter(row => !row.section && row.kind !== 'rest' && (noun !== 'note' || row.kind === 'note') && (noun !== 'link' || row.kind !== 'project')) : rows.filter(row => row.kind === kind);
  box.dataset.count = noun === 'entry' ? (counted.length === 1 ? '1 entry' : `${counted.length} entries`) : plural(counted.length, noun || kind);
  box.style.setProperty('--wlist-cells', columns.map(() => 'auto').join(' '));
  const { projects } = describeWootonCall(cardCalls.get(card)?.name, cardCalls.get(card)?.input);
  const drawn = rows.map(row => listRow(row, columns, projects));
  box.append(...drawn);
  if (rows.length > LIST_ROWS + 1) {
    for (const row of drawn.slice(LIST_ROWS)) row.hidden = true;
    const all = wtoolPart('button', 'sbx-wtool__showcall sbx-wlist__all', `Show all ${rows.length}`);
    all.type = 'button';
    box.append(all);
  }
  if (more) box.append(wtoolPart('div', 'sbx-wlist__more', more));
  if (content) box.append(...filePreview(content));
  putListBox(card, box);
}

/** Lines of a file shown before the rest is asked for. */
const PREVIEW_LINES = 12;

function filePreview(content) {
  const lines = content.replace(/\s+$/, '').split('\n');
  const start = wtoolPart('pre', 'sbx-wlist__file', lines.slice(0, PREVIEW_LINES).join('\n'));
  if (lines.length <= PREVIEW_LINES + 1) { start.textContent = lines.join('\n'); return [start]; }
  const whole = wtoolPart('pre', 'sbx-wlist__file', lines.join('\n'));
  whole.hidden = true;
  start.classList.add('is-cut');
  const all = wtoolPart('button', 'sbx-wtool__showcall sbx-wlist__all', `Show all ${lines.length} lines`);
  all.type = 'button';
  return [start, whole, all];
}

/** The header's own words, once the answer has better ones than the call. */
function setHeadDetail(card, text) {
  const head = wtoolHead(card);
  let el = head.querySelector(':scope > .sbx-wtool__detail');
  if (!text) { el?.remove(); return; }
  if (!el) {
    el = wtoolPart('span', 'sbx-wtool__detail');
    (headSubject(card) || head.querySelector('.sbx-wtool__verb')).after(el);
  }
  el.textContent = text;
  el.title = text;
}

/** The session a call started, or carried on elsewhere, as the row it will be in any list. */
function startedList(card, summary) {
  const tool = card.dataset.wtool;
  const moved = tool === 'move_session_to_group';
  // Moved, the answer names the one it was first.
  const id = summary.sessions[moved ? 1 : 0];
  if (!id || !(moved || /^create_(group_)?session$/.test(tool))) return null;
  const input = cardCalls.get(card)?.input || {};
  const titleOf = key => window.sbSessionInfo?.(key)?.title || '';
  const before = moved ? titleOf(summary.sessions[0]) || summary.sessions[0].slice(0, 8) : '';
  const title = String(input.name || titleOf(id) || (moved && titleOf(summary.sessions[0])) || 'New session');
  card.classList.add('has-started');
  return {
    rows: [{
      kind: 'session', id, title, nested: false, project: (input.projectPath || '').split('/').pop(),
      paths: tool === 'create_session' ? [] : summary.projects,
      notes: before && before !== title ? [`continues “${before}”`] : [],
      marks: [], cells: {}, snippet: String(input.prompt || '').replace(/\s+/g, ' ').trim(),
    }],
    columns: [], more: '',
  };
}

/** A list that came back empty, in its own words. */
function renderNothing(card, text) {
  const box = wtoolPart('div', 'sbx-wlist is-empty', text.trim());
  box.dataset.count = 'none';
  putListBox(card, box);
}

/** Running, done or failed — a pip at the right edge of the header. */
function setWootonStatus(card, state, reason) {
  const status = wtoolSlot(card, 'sbx-wtool__status');
  if (!status) return;
  card.classList.toggle('is-running', state === 'running');
  card.classList.toggle('is-done', state === 'done');
  card.classList.toggle('is-error', state === 'error');
  status.replaceChildren();
  if (state === 'running') {
    status.appendChild(wtoolPart('span', 'sbx-wtool__pip'));
    status.title = 'Running';
  } else if (state === 'done') {
    status.appendChild(makeIcon('check', 12));
    status.title = 'Done';
  } else {
    status.append(makeIcon('circle-x', 12), wtoolPart('span', 'sbx-wtool__failed', 'failed'));
    status.title = reason ? `Failed — ${reason}` : 'Failed';
  }
  status.setAttribute('role', 'img');
  status.setAttribute('aria-label', status.title);
}

/**
 * What came back, one row per line, with its refs made into chips.
 *
 * Not markdown: the server writes plain lines — `[x]` checklists, indented
 * message tails, `  M src/app.js` — and marked would turn half of them into
 * something else. Longer than a glance is folded behind a toggle; a failure
 * never is, because the reason is the whole point of it.
 */
function renderWootonResult(card, text, summary, foldFrom = WTOOL_FOLD_LINES) {
  card.querySelector(':scope > .sbx-wtool__result')?.remove();
  const body = String(text || '').replace(/^\s*\n/, '').replace(/\s+$/, '');
  if (!body) return;

  const section = wtoolPart('div', 'sbx-wtool__result');
  const lines = wtoolPart('div', 'sbx-wtool__lines');
  for (const row of body.split('\n')) {
    lines.appendChild(wtoolPart('div', row.trim() ? 'sbx-wtool__line' : 'sbx-wtool__line is-blank', row));
  }
  decorateMentions(lines, ABSOLUTE_KINDS);

  if (!summary.isError && summary.lines > foldFrom) {
    const toggle = wtoolPart('button', 'sbx-wtool__toggle');
    toggle.type = 'button';
    toggle.dataset.lines = String(summary.lines);
    toggle.setAttribute('aria-expanded', 'false');
    toggle.append(
      makeIcon('chevron-down', 12),
      wtoolPart('span', 'sbx-wtool__toggle-label', `Show result (${summary.lines} lines)`),
    );
    lines.hidden = true;
    section.appendChild(toggle);
  }
  section.appendChild(lines);
  card.appendChild(section);
}

function toggleWootonResult(button) {
  const lines = button.parentElement?.querySelector(':scope > .sbx-wtool__lines');
  if (!lines) return;
  const opening = lines.hidden;
  lines.hidden = !opening;
  button.classList.toggle('is-open', opening);
  button.setAttribute('aria-expanded', String(opening));
  const label = button.querySelector('.sbx-wtool__toggle-label');
  if (label) label.textContent = opening ? 'Hide result' : `Show result (${button.dataset.lines} lines)`;
}

// ── The call behind a card ────────────────────────────────────────
//
// A card says what was done in words; a click on its header shows the call as
// it was made — the tool's real name and everything it was given.

/** @type {WeakMap<HTMLElement, { name: string, input: unknown }>} */
const cardCalls = new WeakMap();

/** Who the card's tool belongs to, and the header as the way to the call. */
function openableHead(card, block, origin) {
  const head = wtoolHead(card);
  head.insertBefore(wtoolPart('span', 'sbx-wtool__origin', origin), head.querySelector('.sbx-wtool__verb'));
  const button = wtoolPart('button', 'sbx-wtool__open');
  button.type = 'button';
  button.title = 'Show the call';
  button.setAttribute('aria-label', 'Show the call');
  button.setAttribute('aria-expanded', 'false');
  button.appendChild(makeIcon('chevron-down', 12));
  head.appendChild(button);
  head.classList.add('is-openable');
  cardCalls.set(card, { name: block.name, input: block.input });
}

function toggleCardCall(card) {
  const call = cardCalls.get(card);
  if (!call) return;
  const shown = card.querySelector(':scope > .sbx-wtool__call');
  const own = card.querySelector(':scope > .sbx-wtool__showcall');
  if (own) own.textContent = shown ? 'Show the call' : 'Hide the call';
  (own || wtoolHead(card).querySelector('.sbx-wtool__open'))?.setAttribute('aria-expanded', String(!shown));
  if (shown) { shown.remove(); return; }
  const section = wtoolPart('div', 'sbx-wtool__call');
  const input = Object.keys(call.input || {}).length ? JSON.stringify(call.input, null, 2) : 'No arguments';
  section.append(
    wtoolPart('div', 'sbx-wtool__callname', call.name),
    wtoolPart('pre', 'sbx-wtool__lines', input),
  );
  wtoolHead(card).after(section);
}

/**
 * A call to a service people know — Slack, Gmail, Jira — as a card in the
 * shape of Buddy's: whose it is, what was done, to what. See mcp-tools.js.
 */
function renderServiceCard(block, opts = {}) {
  const call = describeMcpCall(block.name, block.input);
  const el = document.createElement('div');
  el.className = `sbx-wtool sbx-wtool--service sbx-wtool--${call.kind} jsonl-tool-block`;
  el.style.setProperty('--service', call.color);
  el.dataset.wtool = 'service';
  el.dataset.service = call.service;
  el.dataset.keepOpen = '1';
  if (block.id) el.dataset.toolUseId = block.id;

  const head = wtoolPart('div', 'sbx-wtool__head');
  const badge = wtoolPart('span', 'sbx-wtool__icon');
  badge.appendChild(makeIcon(call.icon, 13));
  head.append(badge, wtoolPart('span', 'sbx-wtool__verb', call.verb));
  const detail = opts.orphan ? 'answer to a call above' : call.detail;
  if (detail) {
    const detailEl = wtoolPart('span', 'sbx-wtool__detail', detail);
    detailEl.title = detail;
    head.appendChild(detailEl);
  }
  el.appendChild(head);
  openableHead(el, block, call.label);
  if (cardCalls.has(el)) cardCalls.get(el).at = opts.at;
  setWootonStatus(el, 'running');
  return el;
}

/** Issues listed before the rest are left to the result. */
const ISSUE_ROWS = 8;

function issueLink(issue, text) {
  if (!issue.url) return wtoolPart('span', 'sbx-issue__key', text);
  const a = wtoolPart('a', 'sbx-issue__key', text);
  a.href = issue.url;
  a.target = '_blank';
  a.rel = 'noopener';
  a.title = `Open in Jira: ${issue.url}`;
  a.appendChild(makeIcon('square-arrow-out-up-right', 10));
  return a;
}

/**
 * How an issue stands. Agents often ask for the title alone; then it is the
 * status last seen by any session, which the tooltip owns up to.
 */
function issueStatus(issue) {
  const kept = issue.status ? null : linkStatuses.all[issue.key];
  const status = issue.status || (kept?.text ? kept : null);
  if (!status) return null;
  const el = taskPill(status);
  if (kept) el.title = `Not in this answer. Last seen ${relativeTime(kept.at, Date.now())}`;
  return el;
}

/** A task's status, with the color and the glyph of how far along it is — task-stage.js. */
function taskPill(status) {
  const { tone, icon } = taskStage(status);
  const el = wtoolPart('span', `sbx-issue__status${tone ? ` is-${tone}` : ''}`, status.text);
  if (icon) {
    el.classList.add('has-glyph');
    el.prepend(makeIcon(icon, 11));
  }
  return el;
}

function issuePerson(label, name) {
  const el = wtoolPart('span', 'sbx-issue__person');
  el.append(wtoolPart('span', 'sbx-issue__label', label), ` ${name || 'nobody'}`);
  return el;
}

/** Said only when it is out of the ordinary: most issues are "Medium". */
function issuePriority({ priority }) {
  return priority?.high ? wtoolPart('span', 'sbx-issue__status is-waiting', priority.text) : null;
}

/** "Overdue by 2 days"; '' while there is time, and for an issue that is done. */
function issueOverdue({ due, status }) {
  const today = localToday();
  if (dueStatus(due, today, taskStage(status).tone === 'done' || status?.state === 'done') !== 'overdue') return '';
  return `Overdue by ${plural(-daysUntil(due, today), 'day')}`;
}

/** Links of an issue drawn before the rest are left to the result. */
const RELATED_ROWS = 4;

/** The issues this one hangs on, each with what it is to it. */
function relatedRows({ related = [] }) {
  const rows = related.slice(0, RELATED_ROWS).map((other) => {
    const row = wtoolPart('div', 'sbx-issue__row');
    const line = wtoolPart('span', 'sbx-issue__summary', other.summary);
    line.title = other.summary;
    line.append(wtoolPart('span', 'sbx-letter__snippet', other.how));
    row.append(issueLink(other, other.key), line);
    const status = issueStatus(other);
    if (status) row.append(status);
    return row;
  });
  if (related.length > RELATED_ROWS) {
    rows.push(wtoolPart('div', 'sbx-issue__label', `+ ${plural(related.length - RELATED_ROWS, 'more link')} in the result`));
  }
  return rows;
}

function issueComment({ by, at, text }) {
  const el = wtoolPart('div', 'sbx-issue__comment');
  const head = wtoolPart('div', 'sbx-issue__meta');
  head.append(wtoolPart('span', 'sbx-issue__person', by || 'Comment'));
  if (at) head.append(letterTime({ at }));
  el.append(head, wtoolPart('div', 'sbx-issue__text', text));
  return el;
}

/**
 * What Jira said, as the issue itself: its title, how it stands, whose it is,
 * how it starts, what it hangs on and what was said last. Several are a list. Only what the answer carries is shown;
 * the answer as it came stays under it, folded.
 */
function renderIssues(card, text) {
  card.querySelector(':scope > .sbx-issues')?.remove();
  const issues = issuesIn(text, cardCalls.get(card)?.input, store.taskBaseUrl);
  if (!issues.length) return;
  const box = wtoolPart('div', 'sbx-issues');

  if (issues.length > 1) {
    for (const issue of issues.slice(0, ISSUE_ROWS)) {
      const row = wtoolPart('div', 'sbx-issue__row');
      const title = wtoolPart('span', 'sbx-issue__summary', issue.summary);
      title.title = issue.summary;
      const overdue = issueOverdue(issue);
      if (overdue) title.append(wtoolPart('span', 'sbx-letter__snippet', overdue));
      row.append(issueLink(issue, issue.key), title);
      if (issue.assignee) row.append(wtoolPart('span', 'sbx-issue__person', issue.assignee));
      row.append(...[issuePriority(issue), issueStatus(issue)].filter(Boolean));
      box.append(row);
    }
    box.dataset.count = plural(issues.length, 'issue');
    if (issues.length > ISSUE_ROWS) {
      box.append(wtoolPart('div', 'sbx-issue__label', `+ ${issues.length - ISSUE_ROWS} more in the result`));
    }
  } else {
    const [issue] = issues;
    // The key is the link now; said twice it is noise.
    const detail = wtoolHead(card).querySelector('.sbx-wtool__detail');
    if (detail?.textContent === issue.key) detail.remove();
    const title = wtoolPart('div', 'sbx-issue__title');
    title.append(issueLink(issue, issue.key), wtoolPart('span', '', issue.summary));
    box.append(title);
    const meta = wtoolPart('div', 'sbx-issue__meta');
    meta.append(...[issueStatus(issue), issuePriority(issue)].filter(Boolean));
    if (issue.type) meta.append(issuePerson('Type', issue.type));
    if (issue.assignee !== undefined) meta.append(issuePerson('Assignee', issue.assignee));
    if (issue.reporter !== undefined) meta.append(issuePerson('Reporter', issue.reporter));
    if (issue.due) {
      const day = `${weekday(issue.due)} ${dueShortDate(issue.due, localToday())}`;
      meta.append(issuePerson('Due', [day, issueOverdue(issue).toLowerCase()].filter(Boolean).join(', ')));
    }
    if (issue.sprint) meta.append(issuePerson('Sprint', issue.sprint));
    if (issue.subtasks) meta.append(issuePerson('Subtasks', `${issue.subtasks.done} of ${issue.subtasks.all} done`));
    if (issue.files) meta.append(issuePerson('Files', String(issue.files)));
    if (meta.childNodes.length) box.append(meta);
    if (issue.text) box.append(wtoolPart('div', 'sbx-issue__text', issue.text));
    box.append(...relatedRows(issue));
    if (issue.comment) box.append(issueComment(issue.comment));
  }
  card.appendChild(box);
}

/** Letters listed before the rest are left to the result. */
const LETTER_ROWS = 8;

/** Where a letter opens, as a link; plain text when that is not known. */
function letterLink({ url }, className, text, service) {
  if (!url) return wtoolPart('span', className, text);
  const a = wtoolPart('a', className, text);
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener';
  a.title = `Open in ${service}`;
  return a;
}

function letterTime(letter) {
  const el = wtoolPart('span', 'sbx-letter__time', relativeTime(letter.at));
  el.title = new Date(letter.at).toLocaleString();
  return el;
}

function letterRow(letter, service) {
  const row = wtoolPart('div', `sbx-letter__row${letter.unread ? ' is-unread' : ''}`);
  const from = wtoolPart('span', 'sbx-letter__from', letter.from);
  from.title = letter.unread ? `${letter.from} — unread` : letter.from;
  const text = letter.text.replace(/\n/g, ' ');
  const line = wtoolPart('span', 'sbx-letter__line');
  line.append(letterLink(letter, 'sbx-letter__subject', letter.subject || text, service));
  if (letter.subject && text) line.append(wtoolPart('span', 'sbx-letter__snippet', text));
  row.append(from, line);
  if (letter.count > 1) {
    const count = wtoolPart('span', 'sbx-letter__count', String(letter.count));
    count.title = `${letter.count} messages in the conversation`;
    row.append(count);
  }
  if (letter.where) row.append(wtoolPart('span', 'sbx-letter__time', letter.where));
  if (letter.at) row.append(letterTime(letter));
  return row;
}

/**
 * What Gmail or Slack said, as the letters themselves: a list of who, about
 * what and when, or the one that was read with how it starts. The answer as it
 * came stays under it, folded.
 */
function renderLetters(card, letters, service) {
  card.querySelector(':scope > .sbx-letters')?.remove();
  if (!letters.length) return;
  const box = wtoolPart('div', 'sbx-letters');
  if (letters.length > 1) {
    for (const letter of letters.slice(0, LETTER_ROWS)) box.append(letterRow(letter, service));
    if (letters.length > LETTER_ROWS) {
      box.append(wtoolPart('div', 'sbx-issue__label', `+ ${letters.length - LETTER_ROWS} more in the result`));
    }
    box.dataset.count = plural(letters.length, service === 'Slack' ? 'message' : 'email');
  } else {
    const [letter] = letters;
    if (letter.subject) {
      const title = wtoolPart('div', 'sbx-issue__title');
      title.append(letterLink(letter, 'sbx-letter__subject', letter.subject, service));
      box.append(title);
    }
    const meta = wtoolPart('div', 'sbx-issue__meta');
    if (letter.from) meta.append(issuePerson('From', letter.from));
    if (letter.to) meta.append(issuePerson('To', letter.to));
    if (letter.where) meta.append(issuePerson('In', letter.where));
    if (letter.at) meta.append(letterTime(letter));
    if (letter.url && !letter.subject) meta.append(letterLink(letter, 'sbx-issue__key', `Open in ${service}`, service));
    if (meta.childNodes.length) box.append(meta);
    if (letter.text) box.append(wtoolPart('div', 'sbx-issue__text', letter.text));
  }
  card.appendChild(box);
}

function eventAnswer(event) {
  const said = event.cancelled ? { text: 'Cancelled', state: '' } : event.answer;
  return said && wtoolPart('span', `sbx-issue__status${said.state ? ` is-${said.state}` : ''}`, said.text);
}

function eventRow(event, sameDay) {
  const row = wtoolPart('div', `sbx-letter__row${event.cancelled ? ' is-cancelled' : ''}`);
  const line = wtoolPart('span', 'sbx-letter__line');
  line.append(letterLink(event, 'sbx-letter__subject', event.title, 'Google Calendar'));
  if (event.place) line.append(wtoolPart('span', 'sbx-letter__snippet', event.place));
  line.title = [event.title, event.place].filter(Boolean).join(' · ');
  row.append(
    wtoolPart('span', 'sbx-event__day', sameDay ? '' : event.day),
    wtoolPart('span', 'sbx-event__time', event.time),
    line,
  );
  if (event.call && !event.cancelled) row.append(letterLink({ url: event.call }, 'sbx-issue__key', 'Join', 'the call'));
  const answer = eventAnswer(event);
  if (answer) row.append(answer);
  return row;
}

/**
 * What Google Calendar said: the events day by day, the one that was read or
 * made with who is in it, or the calendars there are.
 */
function renderCalendar(card, { events, calendars }) {
  card.querySelector(':scope > .sbx-letters')?.remove();
  if (!events.length && !calendars.length) return;
  const box = wtoolPart('div', 'sbx-letters');
  const all = events.length ? events : calendars;
  if (calendars.length) {
    for (const calendar of calendars.slice(0, LETTER_ROWS)) {
      const row = wtoolPart('div', 'sbx-letter__row');
      row.append(wtoolPart('span', 'sbx-letter__line', calendar.name));
      if (calendar.primary) row.append(wtoolPart('span', 'sbx-issue__status', 'Main'));
      if (calendar.zone) row.append(wtoolPart('span', 'sbx-letter__time', calendar.zone));
      box.append(row);
    }
  } else if (events.length > 1) {
    events.slice(0, LETTER_ROWS).forEach((event, i) => box.append(eventRow(event, events[i - 1]?.day === event.day)));
  } else {
    const [event] = events;
    const title = wtoolPart('div', `sbx-issue__title${event.cancelled ? ' is-cancelled' : ''}`);
    title.append(letterLink(event, 'sbx-letter__subject', event.title, 'Google Calendar'));
    const meta = wtoolPart('div', 'sbx-issue__meta');
    const answer = eventAnswer(event);
    if (answer) meta.append(answer);
    meta.append(issuePerson(event.day, event.time));
    if (event.place) meta.append(issuePerson('Where', event.place));
    if (event.organizer) meta.append(issuePerson('Organizer', event.organizer));
    if (event.guests) meta.append(issuePerson('Guests', String(event.guests)));
    if (event.call && !event.cancelled) meta.append(letterLink({ url: event.call }, 'sbx-issue__key', 'Join', 'the call'));
    box.append(title, meta);
    if (event.text) box.append(wtoolPart('div', 'sbx-issue__text', event.text));
  }
  if (all.length > 1) box.dataset.count = plural(all.length, calendars.length ? 'calendar' : 'event');
  if (all.length > LETTER_ROWS) {
    box.append(wtoolPart('div', 'sbx-issue__label', `+ ${all.length - LETTER_ROWS} more in the result`));
  }
  card.appendChild(box);
}

// ── Every other service ───────────────────────────────────────────
//
// service-answers.js reads an answer into a few kinds of part — a title, facts,
// rows, a table, log lines, a curve — and they are drawn here, the same for all.

const ANSWER_ROWS = 8;
const LEVEL_TONES = { error: 'failed', warn: 'waiting', info: 'doing' };

function answerLink(url, className, text) {
  const a = wtoolPart('a', className, text);
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener';
  a.title = url;
  return a;
}

function answerRef({ ref, url }) {
  if (!url) return wtoolPart('span', 'sbx-issue__key', ref);
  const a = answerLink(url, 'sbx-issue__key', ref);
  a.appendChild(makeIcon('square-arrow-out-up-right', 10));
  return a;
}

/** The name itself opens the thing when it has no number in front to click. */
const answerName = ({ ref, url, title }) => (url && !ref
  ? answerLink(url, 'sbx-letter__subject', title) : wtoolPart('span', 'sbx-letter__subject', title));

function answerPills({ status, pills = [] }) {
  return [
    ...(status ? [taskPill({ text: status })] : []),
    ...pills.map(([text, tone, url]) => {
      const className = `sbx-issue__status${tone ? ` is-${tone}` : ''}`;
      return url ? answerLink(url, className, text) : wtoolPart('span', className, text);
    }),
  ];
}

function answerFact([label, value]) {
  if (typeof value !== 'number') return issuePerson(label, value);
  const el = wtoolPart('span', 'sbx-issue__person');
  el.append(wtoolPart('span', 'sbx-issue__label', label), ' ', letterTime({ at: value }));
  return el;
}

function answerRow(row) {
  const el = wtoolPart('div', 'sbx-issue__row');
  const line = wtoolPart('span', 'sbx-letter__line');
  line.append(answerName(row));
  if (row.note) line.append(wtoolPart('span', 'sbx-letter__snippet', row.note));
  line.title = [row.title, row.note].filter(Boolean).join(' · ');
  if (row.ref) el.append(answerRef(row));
  el.append(line);
  if (row.by) el.append(wtoolPart('span', 'sbx-issue__person', row.by));
  el.append(...answerPills(row));
  if (row.at) el.append(letterTime(row));
  return el;
}

/** Numbers to the right, so they can be compared down the column. */
function answerTable({ columns, rows }) {
  const wrap = wtoolPart('div', 'sbx-answer__table');
  const el = document.createElement('table');
  const numeric = columns.map((_, i) => rows.some(r => typeof r[i] === 'number')
    && rows.every(r => typeof r[i] === 'number' || r[i] === ''));
  const rowOf = (tag, cells) => {
    const tr = document.createElement('tr');
    cells.forEach((cell, i) => tr.append(wtoolPart(tag, numeric[i] ? 'is-number' : '',
      typeof cell === 'number' ? cell.toLocaleString('en-GB') : cell)));
    return tr;
  };
  el.createTHead().append(rowOf('th', columns));
  el.createTBody().append(...rows.slice(0, ANSWER_ROWS).map(row => rowOf('td', row)));
  wrap.append(el);
  return wrap;
}

/** Hours and minutes, and the day too when the two ends are on different ones. */
function answerScale({ from, to }) {
  const el = wtoolPart('div', 'sbx-answer__scale');
  const days = new Date(from).toDateString() !== new Date(to).toDateString();
  const said = at => new Date(at).toLocaleString([], {
    hour: '2-digit', minute: '2-digit', ...(days && { day: 'numeric', month: 'short' }),
  });
  el.append(wtoolPart('span', '', said(from)), wtoolPart('span', '', said(to)));
  return el;
}

function answerTrend({ values, from, to }) {
  const [w, h] = [320, 44];
  const top = Math.max(...values);
  const low = Math.min(...values, 0);
  const span = top - low || 1;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  const curve = document.createElementNS(NS, 'polyline');
  const points = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - 2 - ((v - low) / span) * (h - 6)}`).join(' ');
  for (const [node, attributes] of [
    [svg, { viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': `A curve of ${values.length} values, the highest ${top}` }],
    [curve, { points, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke' }],
  ]) for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  svg.append(curve);
  const el = wtoolPart('div', 'sbx-answer__trend');
  el.append(svg);
  if (from && to) el.append(answerScale({ from, to }));
  return el;
}

/** How many in each slice of time, so a burst is seen before a line is read. */
function answerBars({ values, from, to }) {
  const top = Math.max(...values, 1);
  const el = wtoolPart('div', 'sbx-answer__bars');
  const plot = wtoolPart('div', 'sbx-answer__plot');
  plot.setAttribute('role', 'img');
  plot.setAttribute('aria-label', `When these lines came, at most ${top} at once`);
  for (const value of values) {
    const bar = document.createElement('span');
    bar.style.height = `${(value / top) * 100}%`;
    bar.title = String(value);
    plot.append(bar);
  }
  el.append(plot, answerScale({ from, to }));
  return el;
}

/** A line is cut to one row, and is whole in its tooltip. */
function answerLogs(logs) {
  const el = wtoolPart('div', 'sbx-answer__logs');
  for (const { at, level, source, line } of logs) {
    const when = wtoolPart('span', 'sbx-answer__when', at
      ? new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 }) : '');
    if (at) when.title = new Date(at).toLocaleString();
    const text = wtoolPart('span', 'sbx-answer__line', line);
    text.title = line;
    el.append(when, wtoolPart('span', `sbx-answer__level is-${LEVEL_TONES[level] || 'none'}`, level),
      wtoolPart('span', 'sbx-answer__source', source), text);
  }
  return el;
}

function answerMeta(box) {
  let meta = box.querySelector(':scope > .sbx-issue__meta');
  if (!meta) {
    meta = wtoolPart('div', 'sbx-issue__meta');
    const title = box.querySelector(':scope > .sbx-issue__title');
    if (title) title.after(meta); else box.prepend(meta);
  }
  return meta;
}

/** What a service said, drawn; the answer as it came stays under it, folded. */
function renderAnswer(card, answer, pictures) {
  card.querySelector(':scope > .sbx-issues')?.remove();
  if (!answer && !pictures.length) return null;
  const { title, pills = [], status, facts = [], branches, text, code, bars, logs, rows, table, trend, link, noun } = answer || {};
  const box = wtoolPart('div', 'sbx-issues');
  if (title) {
    const head = wtoolPart('div', 'sbx-issue__title');
    if (answer.ref) head.append(answerRef(answer));
    head.append(answerName(answer));
    box.append(head);
  }
  if (status || pills.length || facts.length || link) {
    const meta = answerMeta(box);
    meta.append(...answerPills({ status, pills }), ...facts.map(answerFact));
    if (link) meta.append(answerLink(link.url, 'sbx-issue__key', link.text));
  }
  if (branches) {
    const line = wtoolPart('div', 'sbx-answer__branches');
    line.append(wtoolPart('code', '', branches[0]), wtoolPart('span', 'sbx-issue__label', '→'), wtoolPart('code', '', branches[1]));
    box.append(line);
  }
  if (text) box.append(wtoolPart('div', 'sbx-issue__text', text));
  if (code) box.append(wtoolPart('pre', 'sbx-answer__code', code));
  if (bars) box.append(answerBars(bars));
  if (logs) box.append(answerLogs(logs.slice(0, ANSWER_ROWS)));
  if (rows) box.append(...rows.slice(0, ANSWER_ROWS).map(answerRow));
  if (table) box.append(answerTable(table));
  if (trend) box.append(answerTrend(trend));
  for (const { src } of pictures) box.append(makeChatImage(src, 'sbx-answer__shot'));

  const all = (rows || logs || table?.rows)?.length || 0;
  if (all > 1 && noun) box.dataset.count = noun === 'series' ? `${all} series` : plural(all, noun);
  if (all > ANSWER_ROWS) box.append(wtoolPart('div', 'sbx-issue__label', `+ ${all - ANSWER_ROWS} more in the result`));
  card.appendChild(box);
  return box;
}

/** The addresses of the Kibana servers set up, asked for again after a minute. */
let kibanas = { at: 0, list: Promise.resolve([]) };
function kibanaServers() {
  if (Date.now() - kibanas.at > 60e3) {
    const list = Promise.resolve(window.api?.kibanaServers?.()).then(found => found || [], () => []);
    kibanas = { at: Date.now(), list };
  }
  return kibanas.list;
}

/** "Open in Discover", when the server's address and the query are both known. */
async function addDiscoverLink(card, box, text) {
  const { name, input, at } = cardCalls.get(card) || {};
  if (!name || !box) return;
  const server = parseMcpName(name).server;
  const bases = new Set((await kibanaServers())
    .filter(s => s.name.replace(/[^\w-]/g, '_') === server).map(s => kibanaBase(s.url)).filter(Boolean));
  // Two accounts may each have a "kibana", and which one answered is not said.
  if (bases.size !== 1) return;
  const url = discoverUrl(text, { input, asked: at, base: [...bases][0] });
  if (!url) return;
  const link = answerLink(url, 'sbx-issue__key', 'Open in Discover');
  link.title = 'Open in Discover with this query and time';
  answerMeta(box).append(link);
}

function drawAnswer(card, service, raw, content) {
  const tool = parseMcpName(cardCalls.get(card)?.name)?.tool || '';
  const box = renderAnswer(card, serviceAnswer(service, raw, { tool }), extractImages(content));
  if (service === 'elastic') addDiscoverLink(card, box, raw);
}

/** Its answer: folded past a line, because a service answers with a page of JSON. */
function applyServiceResult(card, data) {
  const { content, isError } = unwrapResult(data);
  const raw = wootonResultText(content);
  const text = readableResult(raw);
  if (!isError) {
    const { service } = card.dataset;
    if (service === 'jira') renderIssues(card, raw);
    else if (service === 'gmail') renderLetters(card, lettersIn(raw), 'Gmail');
    else if (service === 'calendar') renderCalendar(card, calendarIn(raw));
    else if (service === 'slack') renderLetters(card, slackMessagesIn(raw, cardCalls.get(card)?.input), 'Slack');
    else drawAnswer(card, service, raw, content);
    // Confluence comes from the same server as Jira.
    if (service === 'jira' && !card.querySelector(CARD_BOX)) drawAnswer(card, service, raw, content);
  }
  const lines = text.split('\n').filter(row => row.trim());
  renderWootonResult(card, text, { isError, lines: lines.length }, 1);
  setWootonStatus(card, isError ? 'error' : 'done', isError ? (lines[0] || '').slice(0, 120) : '');
  return isError;
}

/**
 * A call to one of WootonPad's own tools, as its card.
 *
 * Carries `jsonl-tool-block` as well as its own classes: the chat view finds a
 * call's block by that class when a result lands after its turn closed, and
 * adoptOrphanResults matches on it too. `keepOpen` keeps collapseToolBlock off
 * it, and applyToolResult / markToolDuration dispatch on `data-wtool`.
 *
 * @param {{ name: string, input?: object, id?: string }} block
 * @param {{ orphan?: boolean }} [opts] an answer drawn without its call
 */
function renderWootonCard(block, opts = {}) {
  const call = describeWootonCall(block.name, block.input);
  const el = document.createElement('div');
  el.className = `sbx-wtool sbx-wtool--${call.kind} jsonl-tool-block`;
  el.dataset.wtool = call.tool || 'unknown';
  el.dataset.keepOpen = '1';
  if (block.id) el.dataset.toolUseId = block.id;

  const head = wtoolPart('div', 'sbx-wtool__head');
  const badge = wtoolPart('span', 'sbx-wtool__icon sbx-wtool__icon--buddy');
  badge.appendChild(makeBuddyFace());
  const verb = wtoolPart('span', 'sbx-wtool__verb', call.verb);
  verb.title = call.tool;
  head.append(badge, verb);
  const about = aboutProject(call.tool, block.input);
  const folder = about.split('/').filter(Boolean).pop();
  const detail = opts.orphan ? 'answer to a call above'
    // The project stands beside it; its folder's name again says nothing.
    : call.detail.split(' · ').filter(bit => bit !== folder).join(' · ');
  if (detail) {
    const detailEl = wtoolPart('span', 'sbx-wtool__detail', detail);
    detailEl.title = detail;
    head.appendChild(detailEl);
  }
  el.appendChild(head);
  // In Buddy's own chat that goes without saying, and the stylesheet drops it.
  openableHead(el, block, 'Buddy');

  setWootonStatus(el, 'running');
  if (about) setHeadSubject(el, makeProjectSubject(about));
  else if (call.sessions.length === 1 && !call.projects.length) setHeadSubject(el, makeSessionSubject(call.sessions[0]));
  addWootonSubjects(el, call.projects, call.sessions);
  return el;
}

/**
 * A card's answer, drawn in: its refs join the subjects, its text goes under
 * them, and the pip says how it went. Safe to run twice — the body is replaced
 * and the subjects are deduplicated.
 *
 * @returns {boolean} whether the call failed, as applyToolResult does
 */
function applyWootonResult(card, data) {
  const { content, isError } = unwrapResult(data);
  const text = wootonResultText(content);
  const summary = summarizeWootonResult(text, isError);
  const tool = card.dataset.wtool;
  const list = summary.isError ? null : wootonList(tool, text) || wootonAnswer(tool, text, cardCalls.get(card)?.input) || startedList(card, summary);
  const nothing = summary.isError || list ? '' : emptyAnswer(tool, text) || (foundNothing(tool, text) ? text : '');
  if (list) {
    if (list.about && !headSubject(card)) setHeadSubject(card, makeProjectSubject(list.about));
    if (list.detail != null) setHeadDetail(card, list.detail);
    renderWootonList(card, list);
    // Every one of them is in the rows.
    card.querySelector(':scope > .sbx-wtool__subjects')?.remove();
    wtoolHead(card).querySelector(':scope > .sbx-wtool__tally')?.remove();
  }
  else if (nothing) renderNothing(card, nothing);
  else addWootonSubjects(card, summary.projects, summary.sessions, summary.titles);
  // The lines themselves are then with the call, behind the header.
  card.classList.toggle('is-told', !!list || !!nothing || (!summary.isError && saysOnlyDone(text)));
  if (tool === 'delete_session' && !summary.isError) markSessionsGone(card);
  renderWootonResult(card, text, summary);
  setWootonStatus(card, summary.isError ? 'error' : 'done', summary.headline);
  return summary.isError;
}

function markWootonDuration(card, ms) {
  if (!Number.isFinite(ms) || ms < 0) return;
  const took = wtoolSlot(card, 'sbx-wtool__took');
  if (took) took.textContent = formatDuration(ms);
}

// ── Memory, as cards ──────────────────────────────────────────────
//
// A Read, Write or Edit of a memory file (memory-tools.js) is remembering, not
// file work, and gets a card of its own in the same shape as the tool cards
// above: a brain, the act, which memory, and the text itself — what was saved,
// what changed, what was recalled.

/** The card's text: plain lines, or an edit's lines out (−) and in (+). */
function renderMemoryLines(card, rows, { isError = false } = {}) {
  card.querySelector(':scope > .sbx-wtool__result')?.remove();
  if (!rows.length) return;
  const section = wtoolPart('div', 'sbx-wtool__result');
  const lines = wtoolPart('div', 'sbx-wtool__lines sbx-memcard__lines');
  for (const row of rows) {
    const cls = row.kind === 'removed' ? ' is-removed' : row.kind === 'added' ? ' is-added' : '';
    lines.appendChild(wtoolPart('div', `sbx-wtool__line${row.text.trim() ? '' : ' is-blank'}${cls}`, row.text));
  }
  if (!isError && rows.length > WTOOL_FOLD_LINES) {
    const toggle = wtoolPart('button', 'sbx-wtool__toggle');
    toggle.type = 'button';
    toggle.dataset.lines = String(rows.length);
    toggle.setAttribute('aria-expanded', 'false');
    toggle.append(
      makeIcon('chevron-down', 12),
      wtoolPart('span', 'sbx-wtool__toggle-label', `Show result (${rows.length} lines)`),
    );
    lines.hidden = true;
    section.appendChild(toggle);
  }
  section.appendChild(lines);
  card.appendChild(section);
}

/**
 * A call that reads or writes a memory file, as its card. Dispatches through
 * `data-wtool` like the tool cards, so results and durations land the same way.
 */
function renderMemoryCard(block) {
  const call = describeMemoryCall(block.name, block.input);
  const el = document.createElement('div');
  el.className = 'sbx-wtool sbx-wtool--memory jsonl-tool-block';
  el.dataset.wtool = 'memory';
  el.dataset.memoryTool = call.tool;
  el.dataset.keepOpen = '1';
  if (block.id) el.dataset.toolUseId = block.id;

  const head = wtoolPart('div', 'sbx-wtool__head');
  const badge = wtoolPart('span', 'sbx-wtool__icon');
  badge.appendChild(makeIcon(call.icon, 13));
  const verb = wtoolPart('span', 'sbx-wtool__verb', call.verb);
  verb.title = call.tool;
  const detail = wtoolPart('span', 'sbx-wtool__detail', call.file);
  detail.title = block.input?.file_path || call.file;
  head.append(badge, verb, detail);
  el.appendChild(head);

  setWootonStatus(el, 'running');
  // What goes in is known before the answer: show it now.
  if (call.tool !== 'Read') renderMemoryLines(el, memoryCallLines(block.name, block.input));
  return el;
}

/** A memory card's answer: a Read's text, or a failure's reason. */
function applyMemoryResult(card, data) {
  const { content, isError } = unwrapResult(data);
  const text = wootonResultText(content);
  if (isError) {
    renderMemoryLines(card, [{ kind: 'plain', text: String(text || 'Failed').trim() }], { isError: true });
  } else if (card.dataset.memoryTool === 'Read') {
    const body = memoryReadText(text);
    renderMemoryLines(card, body ? body.split('\n').map(line => ({ kind: 'plain', text: line })) : []);
  }
  setWootonStatus(card, isError ? 'error' : 'done', isError ? String(text || '').slice(0, 120) : '');
  return isError;
}

/** A call that is drawn as a card: Buddy's tools, a known service's, memory. */
function isCardCall(name, input) {
  return isWootonTool(name) || isServiceTool(name) || isMemoryCall(name, input);
}

function renderCallCard(block, opts) {
  if (isMemoryCall(block.name, block.input)) return renderMemoryCard(block);
  return isWootonTool(block.name) ? renderWootonCard(block, opts) : renderServiceCard(block, opts);
}

// ── One tool, several calls ───────────────────────────────────────
//
// One tool called again and again with nothing between the calls is one step,
// and is one card: a header that counts them and a row per call, which opens to
// the card it would have been alone. The rows *are* those cards, moved in and
// drawn flat — so an answer, a duration or a loose result still finds its call
// by the same node.

const CARD_BOX = ':scope > :is(.sbx-issues, .sbx-letters, .sbx-wlist)';
const RUN_ROWS = ':scope > .sbx-wtool__run > .sbx-wtool';

/** What two neighbours must share to be one card; '' for what never is. */
function runKey(el) {
  if (!el?.classList.contains('sbx-wtool') || el.classList.contains('is-orphan')) return '';
  if (el.dataset.run) return el.dataset.run;
  const name = cardCalls.get(el)?.name || el.dataset.memoryTool || '';
  // The verb too: one tool may save and remove, and those are two acts.
  return name && `${name} ${wtoolHead(el)?.querySelector('.sbx-wtool__verb')?.textContent}`;
}

const chipName = chip => chip.querySelector('.jsonl-mention__title, .sbx-wtool__chip-label')?.textContent || chip.textContent;

/** What a row says of its call: `main`, and `note` in a quieter voice. */
function rowWords(card) {
  const detail = wtoolHead(card).querySelector(':scope > .sbx-wtool__detail')?.textContent || '';
  const chips = Array.from(card.querySelectorAll(':scope > :is(.sbx-wtool__head, .sbx-wtool__subjects) > .sbx-wtool__chip'));
  const call = cardCalls.get(card);
  const asked = isWootonTool(call?.name) ? describeWootonCall(call.name, call.input) : { projects: [], sessions: [] };
  const named = keys => chips.filter(chip => keys.includes(subjectKey(chip))).map(chipName).join(', ');
  const sessions = named(asked.sessions.map(id => `s:${id.toLowerCase()}`));
  const projects = named(asked.projects.map(path => `p:${path}`));
  // Looking, where is what tells the calls apart; acting, it is what was done.
  const looked = card.classList.contains('sbx-wtool--read');
  const [main, ...rest] = (looked ? [sessions, projects, detail] : [sessions, detail, projects]).filter(Boolean);
  if (main) return { main, note: rest.join(' · ') };
  // Asked for nothing in particular: what came back is all there is to say.
  const answer = chips.slice(0, 2).map(chipName).join(', ');
  return { main: answer || call?.name.split('__').pop().replace(/_/g, ' ') || '', note: '' };
}

/** The line of a call in a run. Drawn again when its answer lands. */
function paintRow(card) {
  const head = wtoolHead(card);
  head.querySelector(':scope > .sbx-wtool__rowline')?.remove();
  const line = wtoolPart('span', 'sbx-wtool__rowline');
  const box = card.querySelector(CARD_BOX);
  const title = box?.querySelector(':scope > .sbx-issue__title');
  card.classList.toggle('has-title', !!title);
  if (title) {
    // Said by the row now, and hidden under it — see the stylesheet.
    const status = box.querySelector(':scope > .sbx-issue__meta > .sbx-issue__status:first-child');
    line.append(...title.cloneNode(true).childNodes);
    if (status) line.append(status.cloneNode(true));
  } else {
    const { main, note } = rowWords(card);
    // A project has its mark in front of its name, as in the header.
    const about = headSubject(card);
    if (about?.dataset.mentionProject && chipName(about) === main) line.append(about.querySelector('.sbx-wtool__avatar').cloneNode(true));
    const text = wtoolPart('span', 'sbx-issue__summary', main);
    text.title = [main, note].filter(Boolean).join(' · ');
    if (note) text.append(wtoolPart('span', 'sbx-letter__snippet', note));
    line.append(text);
    if (box?.dataset.count) line.append(wtoolPart('span', 'sbx-issue__label', box.dataset.count));
  }
  head.prepend(line);
}

function openRow(card, open = !card.classList.contains('is-open')) {
  card.classList.toggle('is-open', open);
  const button = wtoolHead(card).querySelector(':scope > .sbx-wtool__open');
  button.setAttribute('aria-expanded', String(open));
}

/** How many calls there are, and how they went together. */
function paintRun(run) {
  const rows = Array.from(run.querySelectorAll(RUN_ROWS));
  const failed = rows.filter(row => row.classList.contains('is-error')).length;
  const running = rows.some(row => row.classList.contains('is-running'));
  wtoolHead(run).querySelector(':scope > .sbx-wtool__detail').textContent = `${rows.length} calls`;
  setWootonStatus(run, running ? 'running' : 'done');
  if (running || !failed) return;
  const said = `${failed} of ${rows.length} failed`;
  const status = wtoolSlot(run, 'sbx-wtool__status');
  status.replaceChildren(wtoolPart('span', 'sbx-wtool__somefailed', said));
  status.title = said;
  status.setAttribute('aria-label', said);
}

/** After a call in a run was answered. A failure opens by itself. */
function settleRow(card, isError) {
  paintRow(card);
  if (isError) openRow(card, true);
  paintRun(card.parentElement.parentElement);
}

/** A card becomes a row: the same node, with a line of its own and a chevron. */
function makeRow(card) {
  if (card.classList.contains('is-row')) return card;
  card.classList.add('is-row');
  const head = wtoolHead(card);
  const button = head.querySelector(':scope > .sbx-wtool__open') || wtoolSlot(card, 'sbx-wtool__open');
  const chevron = wtoolPart('button', 'sbx-wtool__open');
  chevron.type = 'button';
  chevron.title = 'Show what came back';
  chevron.setAttribute('aria-label', chevron.title);
  chevron.appendChild(makeIcon('chevron-down', 12));
  button.replaceWith(chevron);
  if (cardCalls.has(card)) {
    const shown = !!card.querySelector(':scope > .sbx-wtool__call');
    const show = wtoolPart('button', 'sbx-wtool__showcall', shown ? 'Hide the call' : 'Show the call');
    show.type = 'button';
    show.setAttribute('aria-expanded', String(shown));
    card.appendChild(show);
  }
  paintRow(card);
  openRow(card, card.classList.contains('is-error'));
  return card;
}

/** The card around a run, wearing the header of its first call. */
function makeRun(card) {
  const run = wtoolPart('div', card.className);
  run.classList.remove('jsonl-tool-block', 'is-running', 'is-done', 'is-error');
  run.style.cssText = card.style.cssText;
  run.dataset.run = runKey(card);
  const head = wtoolPart('div', 'sbx-wtool__head');
  for (const cls of ['icon', 'origin', 'verb']) {
    const found = wtoolHead(card).querySelector(`:scope > .sbx-wtool__${cls}`);
    if (found) head.append(found.cloneNode(true));
  }
  head.append(wtoolPart('span', 'sbx-wtool__detail'));
  run.append(head, wtoolPart('div', 'sbx-wtool__run'));
  return run;
}

/**
 * Two neighbours into one card, in the later one's place: that entry is the one
 * a page loaded above is held in place by — see joinToolRuns.
 */
function joinCards(first, second) {
  const from = first.parentElement;
  const run = [first, second].find(el => el.dataset.run) || makeRun(first);
  const list = run.querySelector(':scope > .sbx-wtool__run');
  if (run !== second) second.before(run);
  if (first !== run) list.prepend(makeRow(first));
  if (second.dataset.run && second !== run) {
    list.append(...second.querySelectorAll(RUN_ROWS));
    second.remove();
  } else if (second !== run) {
    list.append(makeRow(second));
  }
  if (from !== run.parentElement && !from.querySelector(':scope > :not(.jsonl-when)')) from.remove();
  paintRun(run);
  return run;
}

/**
 * Calls of one tool with nothing between them, each run as one card. Safe to
 * run again: it is, after everything that adds to a transcript.
 */
function joinCardRuns(container) {
  let last = null;
  for (const entry of Array.from(container.children)) {
    if (!entry.classList.contains('jsonl-entry')) { last = null; continue; }
    for (const el of Array.from(entry.children)) {
      if (el.classList.contains('jsonl-when')) continue;
      const key = runKey(el);
      if (key && last && runKey(last) === key) last = joinCards(last, el);
      else last = key ? el : null;
    }
  }
}

/** A card as its own transcript entry, marked so a run of them can sit closer. */
function wootonEntry(card) {
  const el = asEntry(card);
  el.classList.add('sbx-wtool-entry');
  return el;
}

// ── Timestamps ────────────────────────────────────────────────────

/**
 * "2 minutes ago", against the right edge of a message.
 *
 * The absolute time is in the tooltip. Scrolling back through a long session
 * looking for where yesterday ended is the thing this answers, and a wall of
 * `14:03` does not answer it.
 */
function makeWhen(timestamp) {
  const ms = timestamp instanceof Date ? timestamp.getTime() : new Date(timestamp).getTime();
  if (!Number.isFinite(ms)) return null;
  const el = document.createElement('time');
  el.className = 'jsonl-when';
  el.dataset.ts = String(ms);
  el.dateTime = new Date(ms).toISOString();
  el.title = new Date(ms).toLocaleString();
  el.textContent = relativeTime(ms);
  return el;
}

/** Re-read every timestamp already on screen. One pass, driven by one clock. */
function refreshWhen(root) {
  if (!root) return;
  const now = Date.now();
  for (const el of root.querySelectorAll('.jsonl-when[data-ts]')) {
    el.textContent = relativeTime(Number(el.dataset.ts), now);
  }
}

/** Append the stamp, if this render asked for one and the entry carries a time. */
function appendWhen(el, timestamp) {
  if (timestamp == null) return;
  const when = makeWhen(timestamp);
  if (when) el.appendChild(when);
}

// ── Day separators ────────────────────────────────────────────────
//
// "2 minutes ago" answers how long ago one message was; it does not answer
// where yesterday ended. A session left open for a week is one unbroken scroll
// without these, and the only way to find the morning's work is to hover every
// stamp.

/** Local calendar day, which is the day the reader was in — not UTC. */
function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function dayLabel(ms) {
  const today = new Date();
  const key = dayKey(ms);
  if (key === dayKey(today.getTime())) return 'Today';
  if (key === dayKey(today.getTime() - 86400e3)) return 'Yesterday';
  const d = new Date(ms);
  const sameYear = d.getFullYear() === today.getFullYear();
  return d.toLocaleDateString([], sameYear
    ? { weekday: 'short', month: 'long', day: 'numeric' }
    : { month: 'long', day: 'numeric', year: 'numeric' });
}

function makeDayline(ms, key) {
  const el = document.createElement('div');
  el.className = 'sbx-dayline';
  el.dataset.day = key;
  const label = document.createElement('span');
  label.className = 'sbx-dayline__label';
  label.textContent = dayLabel(ms);
  el.appendChild(label);
  return el;
}

/**
 * Put a rule with a date on it where the day changes.
 *
 * Not before the first message: a separator separates, and at the top of the
 * transcript there is nothing above it to be separated from. "TODAY" as the
 * opening line of a chat you have just opened states the obvious and reads as
 * the conversation having been divided when it has not.
 *
 * Rebuilt rather than patched: paging earlier messages in prepends a whole
 * window above what is on screen, which can turn the day the old first message
 * started into a day it no longer starts — and turn the marker this skipped
 * into one that is now worth drawing. Rebuilding is O(children) of attribute
 * reads and mutates only where a marker is actually missing.
 *
 * @returns {string} the last day key seen, so a caller can tell when the day
 *          has turned over without walking the transcript again.
 */
function refreshDayMarkers(container) {
  if (!container) return '';
  for (const stale of container.querySelectorAll(':scope > .sbx-dayline')) stale.remove();
  let last = '';
  for (const el of Array.from(container.children)) {
    const ts = Number(el.dataset?.ts);
    if (!Number.isFinite(ts) || !ts) continue;
    const key = dayKey(ts);
    if (key === last) continue;
    // The first day seen is the day the loaded transcript opens on, which is
    // not a change. Every later one is.
    if (last) container.insertBefore(makeDayline(ts, key), el);
    last = key;
  }
  return last;
}

// ── Tool groups ───────────────────────────────────────────────────
//
// A turn's tool calls arrive as a run: read, read, read, edit, edit. Drawn as
// N loose rows they are N things between two sentences; drawn as one framed
// block they are one step, which is how they were meant.

/** The block's result pane, created on demand. */
function toolContent(toolEl) {
  let content = toolEl.querySelector('.jsonl-tool-content');
  if (!content) {
    content = document.createElement('div');
    content.className = 'jsonl-tool-content';
    toolEl.appendChild(content);
  }
  return content;
}

/** The group an entry consists of, if a group is all it consists of. */
function groupOfEntry(entry) {
  if (!entry || !entry.classList?.contains('jsonl-entry')) return null;
  const first = entry.firstElementChild;
  if (!first?.classList.contains('jsonl-toolgroup')) return null;
  // A stamp is allowed to follow it and nothing else is. refreshStamps appends
  // one to every group the moment it is drawn, so a check for a single child
  // said "not a group" to every group that had been on screen for a frame —
  // which is why a turn's calls merged when read off disk and never live.
  for (let el = first.nextElementSibling; el; el = el.nextElementSibling) {
    if (!el.classList.contains('jsonl-when')) return null;
  }
  return first;
}

/** The group at the end of `container`, if the last entry is nothing else. */
function soleToolGroup(container) {
  return groupOfEntry(container?.lastElementChild);
}

/** The group to add the next call to — reused if the last entry already is one. */
function openToolGroup(container) {
  const open = soleToolGroup(container);
  if (open) return open;
  const entry = document.createElement('div');
  entry.className = 'jsonl-entry jsonl-assistant';
  const group = document.createElement('div');
  group.className = 'jsonl-toolgroup';
  entry.appendChild(group);
  container.appendChild(entry);
  return group;
}

/**
 * Fold a fragment's leading run of calls into the group `lastEntry` already is.
 *
 * The calls of one turn do not arrive together — each is its own message — so
 * without this every call would open its own frame and the grouping would only
 * ever apply to history read back off disk.
 */
function mergeToolGroups(lastEntry, frag) {
  const target = groupOfEntry(lastEntry);
  if (!target) return;
  let head = frag.firstElementChild;
  while (head) {
    const group = groupOfEntry(head);
    if (!group) break;
    while (group.firstChild) target.appendChild(group.firstChild);
    // A block is dated by its last call — see refreshStamps. More calls, later
    // block, so the merge carries the newer time over.
    if (head.dataset.ts) lastEntry.dataset.ts = head.dataset.ts;
    frag.removeChild(head);
    head = frag.firstElementChild;
  }
}

/**
 * Move a message's timestamp onto the block of calls it led to.
 *
 * A sentence followed immediately by the calls it announced is one act, not
 * two: "now the tests" and the three commands that run them happen at the same
 * moment and read as one thing. Stamping both says the same time twice — and
 * stamping the sentence puts the time at the top of a block whose *end* is what
 * anyone reading back wants to know. So the block carries it, dated by its last
 * call, and the sentence above gives its stamp up.
 */
function refreshStamps(container) {
  if (!container) return;
  for (const el of Array.from(container.children)) {
    if (!el.classList?.contains('jsonl-entry')) continue;
    const group = groupOfEntry(el);
    const next = el.nextElementSibling;
    // A day separator in between means they are not the same moment after all.
    const absorbed = !group
      && next?.classList?.contains('jsonl-entry')
      && !!groupOfEntry(next);

    if (absorbed) {
      el.querySelector(':scope > .jsonl-when')?.remove();
      continue;
    }
    if (!group) continue;

    const ts = Number(el.dataset.ts);
    const when = el.querySelector(':scope > .jsonl-when');
    if (!Number.isFinite(ts) || !ts) { when?.remove(); continue; }
    if (!when) appendWhen(el, ts);
    else if (Number(when.dataset.ts) !== ts) when.replaceWith(makeWhen(ts));
  }
}

/**
 * How long the call took, written into its header.
 *
 * Folded, a call says what it did but not what it cost. A 40-second test run
 * and a 40-millisecond file read look identical until the turn is over, and
 * the difference is usually the thing being looked for.
 */
function markToolDuration(toolEl, ms) {
  if (toolEl?.dataset?.wtool) {
    markWootonDuration(toolEl, ms);
    return;
  }
  const header = toolEl?.querySelector?.('.jsonl-tool-header');
  if (!header || !Number.isFinite(ms) || ms < 0) return;
  let took = header.querySelector('.jsonl-tool-took');
  if (!took) {
    took = document.createElement('span');
    took.className = 'jsonl-tool-took';
    header.appendChild(took);
  }
  took.textContent = formatDuration(ms);
  // An ordinary one is there for whoever points at the row.
  took.classList.toggle('is-long', ms >= LONG_CALL_MS);
}

/** From here on a call was worth waiting for, and its row says how long. */
const LONG_CALL_MS = 3000;

// ── What an edit changed ──────────────────────────────────────────
//
// An Edit or a Write is a diff behind a row that counts its lines, as git
// does. Drawn from the call at once, and again from the answer, which knows
// where in the file it was — see edit-diff.js.

/** Lines of one change drawn before the rest are only counted. */
const DIFF_LINES = 1000;
/** All these say is that it went well, which the row does by not saying otherwise. */
const EDIT_WENT_WELL = /^\s*(The file .+ has been (updated|created|overwritten)|File created successfully at)[^\n]*\s*$/;

function makeDiff(hunks) {
  const el = document.createElement('div');
  el.className = 'jsonl-diff';
  let left = DIFF_LINES;
  const blocks = rowsOf(hunks);
  // Numbers are there for all of it or, from the call alone, for none.
  el.classList.toggle('is-numbered', blocks.some(rows => rows.some(row => row.before != null || row.after != null)));
  for (const rows of blocks) {
    const block = document.createElement('div');
    block.className = 'jsonl-diff__hunk';
    for (const row of rows.slice(0, left)) {
      const line = document.createElement('div');
      line.className = `jsonl-diff__line is-${row.kind}`;
      line.append(
        wtoolPart('span', 'jsonl-diff__no', row.before ?? ''),
        wtoolPart('span', 'jsonl-diff__no', row.after ?? ''),
        wtoolPart('span', 'jsonl-diff__sign', { added: '+', deleted: '−', same: '' }[row.kind]),
        wtoolPart('span', 'jsonl-diff__text', row.text),
      );
      block.append(line);
    }
    left -= Math.min(left, rows.length);
    if (block.childNodes.length) el.append(block);
  }
  const rest = blocks.reduce((sum, rows) => sum + rows.length, 0) - DIFF_LINES;
  if (rest > 0) el.append(wtoolPart('div', 'jsonl-diff__more', `+ ${plural(rest, 'more line')}`));
  return el;
}

/** "+200 −50" at the right edge of the row; nothing for a side with no lines. */
function markChangedLines(toolEl, hunks) {
  const header = toolEl.querySelector('.jsonl-tool-header');
  header.querySelector('.jsonl-tool-lines')?.remove();
  const { added, deleted } = countLines(hunks);
  if (!added && !deleted) return;
  const el = wtoolPart('span', 'jsonl-tool-lines');
  if (added) el.append(wtoolPart('span', 'is-added', `+${added}`));
  if (deleted) el.append(wtoolPart('span', 'is-deleted', `−${deleted}`));
  el.title = [added && `${plural(added, 'line')} added`, deleted && `${plural(deleted, 'line')} removed`].filter(Boolean).join(', ');
  header.insertBefore(el, header.querySelector('.jsonl-tool-took'));
}

function fileChange(name, input) {
  const hunks = hunksOfCall(name, input);
  const el = toolBlock(TOOL_ICON[name], name, '<code>' + escHtml(shortPath(input.file_path)) + '</code>',
    hunks.length ? makeDiff(hunks) : null);
  el.dataset.fileChange = name;
  markChangedLines(el, hunks);
  return el;
}

/** The answer to an Edit or a Write: the diff as it was made, or why it was not. */
function applyFileChange(toolEl, { content, isError, patch }) {
  if (isError) toolEl.querySelector('.jsonl-tool-lines')?.remove();
  else if (patch) markChangedLines(toolEl, patch);
  const text = extractResultText(content);
  const quiet = !isError && EDIT_WENT_WELL.test(text || '');
  if (!patch?.length && quiet) return;
  withToolContent(toolEl, (body) => {
    if (patch?.length && !isError) {
      body.querySelector('.jsonl-diff')?.remove();
      body.prepend(makeDiff(patch));
    }
    if (!quiet) renderToolResult(content, body);
  });
}

const toolRenderers = {
  Read(input) {
    const path = input.file_path || '';
    let range = '';
    if (input.offset || input.limit) {
      const start = input.offset || 0;
      range = input.limit ? `:${start}-${start + input.limit}` : `:${start}`;
    }
    const el = toolBlock(TOOL_ICON.Read, 'Read', '<code>' + escHtml(shortPath(path) + range) + '</code>', null);
    el.dataset.read = '1';
    return el;
  },

  Edit(input) {
    return fileChange('Edit', input);
  },

  Write(input) {
    return fileChange('Write', input);
  },

  Bash(input) {
    const cmd = input.command || '';
    const pre = document.createElement('pre');
    // Opened, a shell call is a terminal: the line that was typed, and what
    // came back under it. The two panes are drawn off these classes — the
    // answer is appended into the same body later, by applyToolResult, so the
    // block is marked here and the stylesheet does the rest.
    pre.className = 'jsonl-tool-cmd-block jsonl-term__in';
    pre.textContent = cmd;
    // The header is all there is while the call is folded: what the command is
    // for, in Claude's own words when it gave them. The command is a click away.
    const head = truncateCommand(cmd);
    const said = previewLine(input.description, 140);
    const el = toolBlock(TOOL_ICON.Bash, 'Bash', said ? escHtml(said) : head ? '<code>' + escHtml(head) + '</code>' : null, pre);
    if (said) el.querySelector('.jsonl-tool-summary').title = cmd;
    el.classList.add('jsonl-tool-block--bash');
    return el;
  },

  Grep(input) {
    const pattern = input.pattern || '';
    const path = input.path || '';
    const sp = path ? shortPath(path) : '';
    const summary = '<code>' + escHtml(pattern) + (sp ? ' in ' + escHtml(sp) : '') + '</code>';
    return toolBlock(TOOL_ICON.Grep, 'Grep', summary, null);
  },

  Glob(input) {
    const pattern = input.pattern || '';
    return toolBlock(TOOL_ICON.Glob, 'Glob', '<code>' + escHtml(pattern) + '</code>', null);
  },

  Agent(input) {
    const desc = input.description || '';
    const type = input.subagent_type || '';
    const summary = (type ? '<span class="jsonl-tool-detail">' + escHtml(type) + '</span> ' : '')
      + escHtml(desc);
    return toolBlock(TOOL_ICON.Agent, 'Agent', summary, null);
  },

  // ── The three that leave the machine ────────────────────────────
  //
  // The one kind of call whose answer did not come from this computer. What they went looking
  // for is the whole summary — a search you cannot read the query of is a row
  // that says only that some searching happened.

  WebSearch(input) {
    const query = input.query || '';
    const domains = input.allowed_domains || [];
    const summary = '<code>' + escHtml(query) + '</code>'
      + (domains.length
        ? ' <span class="jsonl-tool-detail">in ' + escHtml(domains.join(', ')) + '</span>'
        : '');
    return toolBlock(TOOL_ICON.WebSearch, 'Search', summary, null);
  },

  WebFetch(input) {
    const url = input.url || '';
    // The host is what says where this went; the path is usually longer than
    // the row and says less.
    let host = url;
    try { host = new URL(url).host; } catch { /* not a URL the browser parses */ }
    const summary = '<code>' + escHtml(host) + '</code>'
      + (input.prompt ? ' <span class="jsonl-tool-detail">' + escHtml(truncateCommand(input.prompt)) + '</span>' : '');
    const content = url ? makeInlineContent('jsonl-tool-result', url) : null;
    return toolBlock(TOOL_ICON.WebFetch, 'Fetch', summary, content);
  },

  // Not a web call, but the same gesture: go and find out what is available
  // before using it. `select:` queries name the tools outright and read better
  // without the prefix.
  Skill(input) {
    return toolBlock('puzzle', 'Skill', '<code>' + escHtml(input.skill || '') + '</code>', null);
  },
  ExitPlanMode(input) {
    const plan = String(input.plan || '');
    const body = document.createElement('div');
    body.className = 'jsonl-text';
    setRichText(body, plan);
    const title = plan.match(/^#+\s+(.+)$/m)?.[1] || previewLine(plan, 100);
    return toolBlock('list-todo', 'Plan', '<span class="jsonl-tool-detail">' + escHtml(title) + '</span>', body);
  },
  ToolSearch(input) {
    const query = String(input.query || '');
    const select = query.startsWith('select:');
    if (!select) return toolBlock(TOOL_ICON.ToolSearch, 'Tools', '<code>' + escHtml(query) + '</code>', null);
    // The names themselves are what the row opens to.
    const names = query.slice(7);
    return toolBlock(TOOL_ICON.ToolSearch, 'Loaded tools',
      '<span class="jsonl-tool-detail">' + escHtml(describeToolNames(names)) + '</span>',
      makeInlineContent('jsonl-tool-result', names.split(',').map(s => s.trim()).join('\n')));
  },
};

function renderMcpAction(name, input) {
  const action = input.action;
  const shortName = name.replace(/^mcp__/, '').split('__').pop();
  const actionLabels = {
    type: 'Type', screenshot: 'Screenshot', click: 'Click', scroll: 'Scroll',
    hover: 'Hover', drag: 'Drag', key: 'Key', wait: 'Wait',
    javascript_exec: 'JS Exec', navigate: 'Navigate',
  };
  const label = actionLabels[action] || action;
  let summary = '<span class="jsonl-tool-detail">' + escHtml(shortName) + '</span>';
  let content = null;

  if (action === 'type' && input.text) {
    summary += ' <code>' + escHtml(input.text.length > 80 ? input.text.slice(0, 80) + '...' : input.text) + '</code>';
  } else if (action === 'click' && (input.x != null || input.selector)) {
    const target = input.selector || `(${input.x}, ${input.y})`;
    summary += ' <code>' + escHtml(target) + '</code>';
  } else if (action === 'key' && input.key) {
    summary += ' <code>' + escHtml(input.key) + '</code>';
  } else if (action === 'navigate' && input.url) {
    summary += ' <code>' + escHtml(input.url.length > 80 ? input.url.slice(0, 80) + '...' : input.url) + '</code>';
  } else if (action === 'scroll') {
    const dir = input.direction || (input.deltaY > 0 ? 'down' : 'up');
    summary += ' <span class="jsonl-tool-detail">' + escHtml(dir) + '</span>';
  } else if (action === 'javascript_exec' && input.text) {
    const pre = document.createElement('pre');
    pre.className = 'jsonl-tool-cmd-block';
    pre.textContent = input.text;
    content = pre;
  }

  return toolBlock('globe', label, summary, content);
}

function renderToolUse(block) {
  const name = block.name || 'unknown';
  const input = block.input || {};
  const renderer = toolRenderers[name];
  if (renderer) {
    // A renderer may decline — a malformed payload it cannot draw — and the
    // generic block below is the honest answer when it does.
    try {
      const el = renderer(input, block);
      if (el) return el;
    } catch {}
  }
  if (input.action) {
    try { return renderMcpAction(name, input, block); } catch {}
  }
  // A server nobody here has heard of still has a name and a verb.
  const mcp = describeMcpCall(name, input);
  if (mcp) {
    return toolBlock('plug', mcp.label,
      escHtml(mcp.verb) + (mcp.detail ? ' <span class="jsonl-tool-detail">' + escHtml(mcp.detail) + '</span>' : ''),
      makeCollapsible('jsonl-tool-result', name, input, true));
  }
  return toolBlock('wrench', name, '', makeCollapsible('jsonl-tool-result', 'Input', input, true));
}

function renderLocalCommand({ cmd, output }) {
  const pre = document.createElement('pre');
  pre.className = 'jsonl-tool-cmd-block jsonl-term__in';
  pre.textContent = cmd;

  const head = truncateCommand(cmd);
  const el = toolBlock(TOOL_ICON.Bash, 'Bash',
    '<span class="jsonl-tool-detail">local</span>'
    + (head ? ' <code>' + escHtml(head) + '</code>' : ''), pre);
  // A command the user typed is the same two panes as one the model ran.
  el.classList.add('jsonl-tool-block--bash');

  if (output) {
    let contentEl = el.querySelector('.jsonl-tool-content');
    if (!contentEl) {
      contentEl = document.createElement('div');
      contentEl.className = 'jsonl-tool-content';
      el.appendChild(contentEl);
    }
    const resultPre = document.createElement('pre');
    resultPre.className = 'jsonl-tool-cmd-block jsonl-term__out';
    resultPre.textContent = output;
    contentEl.appendChild(resultPre);
  }

  return el;
}

// ── Local slash commands ──────────────────────────────────────────

/**
 * `/usage` and what it printed, as one block.
 *
 * The CLI records a slash command as three envelopes of XML addressed to the
 * model — a caveat telling it not to answer, the invocation, and the output.
 * Rendered as prose they were three bubbles of tags where the user ran one
 * command; this is the command.
 */
function renderSlashCall(call) {
  const el = document.createElement('div');
  el.className = 'jsonl-slash';
  el.dataset.slash = call.name;

  const head = document.createElement('div');
  head.className = 'jsonl-slash__head';
  const sigil = document.createElement('span');
  sigil.className = 'jsonl-slash__sigil';
  sigil.textContent = '/';
  const name = document.createElement('span');
  name.className = 'jsonl-slash__name';
  name.textContent = call.name;
  head.append(sigil, name);
  if (call.args) {
    const args = document.createElement('span');
    args.className = 'jsonl-slash__args';
    args.textContent = call.args;
    head.appendChild(args);
  }
  el.appendChild(head);
  return el;
}

function makeSlashOutput(text, isError) {
  const pre = document.createElement('pre');
  pre.className = 'jsonl-slash__out' + (isError ? ' is-error' : '');
  pre.textContent = text;
  return pre;
}

/** Wrap a block as its own transcript entry. */
function asEntry(node) {
  const el = document.createElement('div');
  el.className = 'jsonl-entry jsonl-assistant';
  el.appendChild(node);
  return el;
}

/**
 * Fold a command's output into the invocation above it.
 *
 * Live, the two arrive as separate messages — the CLI prints after it runs —
 * so without this the output is an orphan block under a command that looks
 * like it did nothing.
 */
function mergeSlashOutput(lastEntry, frag) {
  const call = lastEntry?.firstElementChild;
  // An invocation takes an output; an output-only block — which is what a
  // window starting mid-command produces — has no head and takes nothing.
  if (!call?.classList?.contains('jsonl-slash')
      || !call.querySelector(':scope > .jsonl-slash__head')) return;

  let head = frag.firstElementChild;
  let merged = false;
  while (head) {
    const block = head.firstElementChild;
    if (!block?.classList?.contains('jsonl-slash')
        || block.querySelector(':scope > .jsonl-slash__head')) break;
    for (const out of Array.from(block.children)) call.appendChild(out);
    if (head.dataset.ts) lastEntry.dataset.ts = head.dataset.ts;
    frag.removeChild(head);
    head = frag.firstElementChild;
    merged = true;
  }

  // The command and its output are one act, so the stamp is the output's —
  // the same rule a block of tool calls follows.
  if (!merged) return;
  const when = lastEntry.querySelector(':scope > .jsonl-when');
  const ts = Number(lastEntry.dataset.ts);
  if (when && Number.isFinite(ts) && ts) when.replaceWith(makeWhen(ts));
}

function getEntryText(entry) {
  if (!entry) return null;
  const content = entry.message?.content || entry.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.filter(b => b.type === 'text').map(b => b.text).join('\n');
  }
  return null;
}

function mergeLocalCommandEntries(entries) {
  const result = [];
  let i = 0;
  while (i < entries.length) {
    const entry = entries[i];
    const text = getEntryText(entry);
    // A slash command's own records: the caveat, the invocation and the output,
    // as three consecutive entries. Handled before the `!`-bash case below,
    // which shares the caveat and would otherwise swallow them and give up.
    const envelope = text && !/<bash-input>/.test(text) ? localCommandEnvelope(text) : null;

    if (envelope?.kind === 'caveat') {
      // An instruction to the model about what follows. Never a message.
      i++;
      continue;
    }

    if (envelope?.kind === 'call') {
      const call = { name: envelope.name, args: envelope.args, output: '', isError: false };
      i++;
      // The output is a later entry, and a command can print nothing at all.
      while (i < entries.length) {
        const next = localCommandEnvelope(getEntryText(entries[i]));
        if (next?.kind !== 'output') break;
        call.output = call.output ? `${call.output}\n${next.text}` : next.text;
        call.isError = call.isError || next.isError;
        i++;
      }
      result.push({ type: 'local-slash', _localSlash: call, timestamp: entry.timestamp });
      continue;
    }

    if (envelope?.kind === 'output') {
      // Output whose invocation is not in this window — paging back lands here.
      result.push({
        type: 'local-slash',
        _localSlash: { name: '', args: '', output: envelope.text, isError: envelope.isError },
        timestamp: entry.timestamp,
      });
      i++;
      continue;
    }

    if (text && (/<local-command-caveat>/.test(text) || /<bash-input>/.test(text))) {
      let combined = '';
      const start = i;
      while (i < entries.length) {
        const t = getEntryText(entries[i]);
        if (!t) break;
        if (i > start && !/<bash-input>|<bash-stdout>|<bash-stderr>|<local-command-caveat>/.test(t)) break;
        combined += t + '\n';
        i++;
        if (/<\/bash-stdout>|<\/bash-stderr>/.test(t)) break;
      }

      const inputMatch = combined.match(/<bash-input>([\s\S]*?)<\/bash-input>/);
      if (inputMatch) {
        const cmd = inputMatch[1].trim();
        const stdoutMatch = combined.match(/<bash-stdout>([\s\S]*?)<\/bash-stdout>/);
        const stderrMatch = combined.match(/<bash-stderr>([\s\S]*?)<\/bash-stderr>/);
        const stdout = stdoutMatch ? stdoutMatch[1].trim() : '';
        const stderr = stderrMatch ? stderrMatch[1].trim() : '';
        const output = [stdout, stderr].filter(Boolean).join('\n');
        result.push({ _localCmd: { cmd, output }, type: 'local-command' });
      } else {
        for (let j = start; j < i; j++) result.push(entries[j]);
      }
    } else {
      result.push(entry);
      i++;
    }
  }
  return result;
}

function mergeLocalCommandBlocks(blocks) {
  const hasLocalCmd = blocks.some(b => b.type === 'text' && b.text && /<bash-input>/.test(b.text));
  if (!hasLocalCmd) return blocks;

  let combined = '';
  for (const b of blocks) {
    if (b.type === 'text' && b.text) combined += b.text + '\n';
  }

  const inputMatch = combined.match(/<bash-input>([\s\S]*?)<\/bash-input>/);
  if (!inputMatch) return blocks;

  const cmd = inputMatch[1].trim();
  const stdoutMatch = combined.match(/<bash-stdout>([\s\S]*?)<\/bash-stdout>/);
  const stderrMatch = combined.match(/<bash-stderr>([\s\S]*?)<\/bash-stderr>/);
  const stdout = stdoutMatch ? stdoutMatch[1].trim() : '';
  const stderr = stderrMatch ? stderrMatch[1].trim() : '';
  const output = [stdout, stderr].filter(Boolean).join('\n');

  const merged = { type: 'text', text: combined, _localCmd: { cmd, output } };
  const result = [];
  let replacedText = false;
  for (const b of blocks) {
    if (b.type === 'text') {
      if (!replacedText) { result.push(merged); replacedText = true; }
    } else {
      result.push(b);
    }
  }
  return result;
}

function extractImages(data) {
  const images = [];
  if (!data) return images;
  if (typeof data === 'string') {
    const imgMatches = data.matchAll(/\{"type"\s*:\s*"image"\s*,\s*"source"\s*:\s*\{[^}]*"data"\s*:\s*"([^"]+)"[^}]*\}/g);
    for (const m of imgMatches) {
      const base64 = m[1];
      const mediaMatch = m[0].match(/"media_type"\s*:\s*"([^"]+)"/);
      const mediaType = mediaMatch ? mediaMatch[1] : 'image/jpeg';
      images.push({ src: `data:${mediaType};base64,${base64}` });
    }
    return images;
  }
  if (Array.isArray(data)) {
    for (const block of data) {
      if (block.type === 'image' && block.source?.data) {
        const mediaType = block.source.media_type || 'image/jpeg';
        images.push({ src: `data:${mediaType};base64,${block.source.data}` });
      }
    }
  }
  return images;
}

function extractResultText(data) {
  if (!data) return null;
  if (typeof data === 'string') {
    const cleaned = data.replace(/\{"type"\s*:\s*"image"\s*,\s*"source"\s*:\s*\{[^}]*\}\s*\}/g, '').trim();
    return cleaned || null;
  }
  if (Array.isArray(data)) {
    const texts = data.filter(b => b.type === 'text' || b.text).map(b => b.text || JSON.stringify(b));
    return texts.length ? texts.join('\n') : null;
  }
  return JSON.stringify(data, null, 2);
}

/**
 * An image in the transcript, at whatever size the row can spare, opening full
 * screen on click.
 *
 * One helper for all four sources — a screenshot a tool returned, one Claude
 * sent, one the user pasted, and the `[Image: source:]` line an older CLI
 * wrote — because they are the same object to the reader, and the click was
 * previously re-implemented per source.
 *
 * @param {string} src   a `data:` or `file:` URL
 * @param {string} [extra] one more class, for the callers that style it
 */
// Opening it full size is handled by the delegate above, off the class.
function makeChatImage(src, extra) {
  const img = document.createElement('img');
  img.className = 'jsonl-tool-screenshot jsonl-clickable-img' + (extra ? ` ${extra}` : '');
  img.src = src;
  return img;
}

function renderToolResult(resultData, container) {
  const images = extractImages(resultData);
  const textParts = extractResultText(resultData);
  if (textParts) {
    container.appendChild(makeInlineContent('jsonl-tool-result', textParts));
  }
  for (const img of images) {
    const imgEl = makeChatImage(img.src);
    if (img.alt) imgEl.alt = img.alt;
    container.appendChild(imgEl);
  }
}

// ── A call that failed ────────────────────────────────────────────
//
// The CLI marks it on the result block — `is_error: true` — and for a shell
// command writes the status into the first line of the output. Folded, that
// line is behind a click, so the row itself said nothing: a turn where one
// command in nine came back non-zero looked exactly like a turn where none did.

/** `Exit code 127\n(eval):1: command not found: timeout` */
const EXIT_CODE = /^\s*Exit code (\d+)\b/;

/**
 * Say on the row that this one came back failed, and with what status.
 */
function markToolFailed(toolEl, content) {
  // A card says so with its own pip — see setWootonStatus.
  if (toolEl?.dataset?.wtool) {
    if (!toolEl.classList.contains('is-error')) setWootonStatus(toolEl, 'error');
    return;
  }
  if (!toolEl || toolEl.classList.contains('jsonl-tool-block--failed')) return;
  toolEl.classList.add('jsonl-tool-block--failed');

  const header = toolEl.querySelector('.jsonl-tool-header');
  if (!header) return;
  const text = typeof content === 'string' ? content : (extractResultText(content) || '');
  const code = EXIT_CODE.exec(text);
  const chip = document.createElement('span');
  chip.className = 'jsonl-tool-failed';
  chip.textContent = code ? `exit ${code[1]}` : 'failed';
  // Before the duration, which is pinned to the right edge of the row.
  const took = header.querySelector('.jsonl-tool-took');
  if (took) header.insertBefore(chip, took);
  else header.appendChild(chip);
}

/**
 * A stored result, which may or may not have been kept with its error flag.
 *
 * The maps that hold results between a call and its answer predate the flag and
 * some still hold the bare content, so both shapes are read here rather than at
 * six call sites. The wrapper is recognised by carrying `isError` — a real
 * payload with a `content` field (a Write result, say) does not.
 */
function unwrapResult(data) {
  const wrapped = data && typeof data === 'object' && !Array.isArray(data)
    && 'content' in data && 'isError' in data;
  return wrapped
    ? { content: data.content, isError: !!data.isError, ...(data.patch && { patch: data.patch }) }
    : { content: data, isError: false };
}

// ── What a shell call cost the context ────────────────────────────
//
// A command's output goes into the conversation whole, and the ones that eat a
// window are not the ones that look expensive: `git log` is four lines, one
// `go test ./...` is four thousand. Folded, nothing on the row said so.
//
// No token count is written down anywhere — a Bash result carries stdout,
// stderr and a return code and nothing else — so this is an estimate from the
// output's length at four characters to the token, and it says `~` because of
// that.
//
// The bands are calibrated, not guessed: across 3537 shell results in the eight
// largest transcripts on this machine the median call was ~97 tokens and the
// 75th percentile ~292. 400 / 1200 / 3000 puts 82% of calls in the quiet grey,
// 16% in amber, 2% in orange and 0.2% in red — so the colour means "unusual"
// rather than "large", which is the only way it is worth looking at.
const CHARS_PER_TOKEN = 4;
const WEIGHT_BANDS = [
  { from: 3000, cls: ' is-red' },
  { from: 1200, cls: ' is-orange' },
  { from: 400, cls: ' is-amber' },
];

function markToolWeight(toolEl, content) {
  // Bash only. The bands are the shape of *shell* output; a Read of a long file
  // is legitimately thousands of tokens and would sit permanently in red.
  if (!toolEl?.classList?.contains('jsonl-tool-block--bash')) return;
  const header = toolEl.querySelector('.jsonl-tool-header');
  if (!header) return;

  const text = typeof content === 'string' ? content : (extractResultText(content) || '');
  const tokens = Math.round(text.length / CHARS_PER_TOKEN);
  if (!tokens) return;

  let chip = header.querySelector('.jsonl-tool-weight');
  if (!chip) {
    chip = document.createElement('span');
    // Before the duration, which stays pinned to the right edge of the row.
    header.insertBefore(chip, header.querySelector('.jsonl-tool-took'));
  }
  chip.className = 'jsonl-tool-weight' + (WEIGHT_BANDS.find(b => tokens >= b.from)?.cls || '');
  chip.textContent = '~' + shortTokenCount(tokens);
  chip.title = `${text.length.toLocaleString()} characters of output`
    + ` — roughly ${tokens.toLocaleString()} tokens of context`;
}

/** A line of a file as Read answers with it: its number, then the text. */
const NUMBERED = /^ *\d+[\t→]/;

/**
 * How much of a file a Read brought back. Counted from the answer, without the
 * numbers it puts before each line; null when it is not lines of a file — a
 * picture, a PDF, a note that nothing changed since the last look.
 */
function readSize(content) {
  let lines = 0;
  let bytes = 0;
  const encoder = new TextEncoder();
  for (const line of (extractResultText(content) || '').split('\n')) {
    const number = NUMBERED.exec(line);
    if (!number) continue;
    lines++;
    bytes += encoder.encode(line).length - encoder.encode(number[0]).length + 1;
  }
  return lines ? { lines, bytes: bytes - 1 } : null;
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function markReadSize(toolEl, content) {
  const header = toolEl?.dataset?.read && toolEl.querySelector('.jsonl-tool-header');
  const size = header && readSize(content);
  if (!size) return;
  header.querySelector('.jsonl-tool-size')?.remove();
  header.insertBefore(wtoolPart('span', 'jsonl-tool-size', `${plural(size.lines, 'line')} · ${formatBytes(size.bytes)}`),
    header.querySelector('.jsonl-tool-took'));
}

/** The tool's answer, into the call it belongs to, marked if it failed. */
function applyToolResult(toolEl, data) {
  // A WootonPad tool card draws its answer itself — subjects, rows and pip.
  const kind = toolEl?.dataset?.wtool;
  if (kind) {
    const apply = { memory: applyMemoryResult, service: applyServiceResult }[kind] || applyWootonResult;
    const failed = apply(toolEl, data);
    if (toolEl.classList.contains('is-row')) settleRow(toolEl, failed);
    return failed;
  }
  const answer = unwrapResult(data);
  const { content, isError } = answer;
  if (toolEl.dataset?.fileChange) applyFileChange(toolEl, answer);
  else withToolContent(toolEl, (body) => renderToolResult(content, body));
  if (isError) markToolFailed(toolEl, content);
  else markReadSize(toolEl, content);
  markToolWeight(toolEl, content);
  markToolShots(toolEl);
  return isError;
}

// ── What a call was shown ─────────────────────────────────────────
//
// A screenshot is the one answer worth seeing without opening the row: small
// copies of the last few sit on it, as in the official client.

const SHOTS_SHOWN = 3;
const SHOT_PX = 80;   // twice the height it is drawn at

/** The pictures in a call's answer, whether the row is open or folded. */
function shotsOf(toolEl) {
  return toolEl ? withToolContent(toolEl, body => Array.from(body.querySelectorAll('img'), img => img.getAttribute('src'))) : [];
}

/** A copy of its own size: the row must not hold every picture a second time. */
async function shrink(src) {
  const img = new Image();
  img.src = src;
  await img.decode();
  const scale = Math.min(1, SHOT_PX / img.naturalHeight);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/webp', 0.7);
}

function markToolShots(toolEl) {
  const header = toolEl?.querySelector?.('.jsonl-tool-header');
  if (!header) return;
  const all = shotsOf(toolEl);
  header.querySelector('.jsonl-tool-shots')?.remove();
  if (!all.length) return;
  const strip = document.createElement('span');
  strip.className = 'jsonl-tool-shots';
  const from = Math.max(0, all.length - SHOTS_SHOWN);
  if (from) strip.append(`+${from}`);
  for (let i = from; i < all.length; i++) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'jsonl-tool-shot';
    button.dataset.shot = String(i);
    button.setAttribute('aria-label', `Open picture ${i + 1} of ${all.length}`);
    strip.appendChild(button);
    shrink(all[i]).then((small) => {
      const img = document.createElement('img');
      img.alt = '';
      img.src = small;
      button.appendChild(img);
    }).catch(() => button.remove());   // not a picture this browser can read
  }
  header.insertBefore(strip, header.querySelector('.jsonl-tool-weight, .jsonl-tool-took'));
}

// ── An answer whose call is not on screen ─────────────────────────
//
// A window of the transcript can start in the middle of a turn, and then the
// results of calls made in the page above arrive with nothing to fold into.
// They used to render as a bare "Tool Result": no tool, no reason for being
// there, no cost. Three things nobody could recover without opening it and
// guessing from the output.

/** Every tool that draws its own row, and the colour it draws it in. */
const TOOL_ICON = {
  Read: 'eye',
  Edit: 'pencil',
  Write: 'file-plus',
  Bash: 'terminal',
  Grep: 'search',
  Glob: 'search',
  Agent: 'bot',
  WebSearch: 'globe',
  WebFetch: 'globe',
  ToolSearch: 'wrench',
};

/**
 * Which tool produced this, read off the shape of what it produced.
 *
 * The `toolUseResult` the CLI writes beside a result is a different object per
 * tool, and that is enough to name it without the call — which is the whole
 * point, since the call is what is missing.
 */
function toolFromResult(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
  if ('stdout' in result || 'stderr' in result) return 'Bash';
  if ('total_deferred_tools' in result) return 'ToolSearch';
  if ('searchCount' in result || ('query' in result && Array.isArray(result.results))) return 'WebSearch';
  if ('codeText' in result && 'bytes' in result) return 'WebFetch';
  if ('oldString' in result && 'structuredPatch' in result) return 'Edit';
  if (result.type === 'create' && result.filePath) return 'Write';
  if (result.type === 'text' && result.file) return 'Read';
  if ('filenames' in result || 'numFiles' in result) return 'Glob';
  return null;
}

/** 12400 → "12.4k" — a count that has to fit on a row beside three others. */
function shortTokenCount(n) {
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1000) return (n / 1000).toFixed(n >= 10_000 ? 0 : 1) + 'k';
  return String(n);
}

/**
 * What the call cost, when the result says so.
 *
 * Most do not — a shell command's answer carries its output and nothing else,
 * and the duration for those is reconstructed from the entry timestamps by the
 * caller. This reports only what is actually written down.
 */
function resultCost(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return '';
  const parts = [];

  const ms = Number.isFinite(result.totalDurationMs) ? result.totalDurationMs
    : Number.isFinite(result.durationSeconds) ? result.durationSeconds * 1000
    : null;
  if (ms != null) parts.push(formatDuration(ms));

  const usage = result.usage || {};
  const tokens = Number.isFinite(result.totalTokens)
    ? result.totalTokens
    : (usage.input_tokens || 0) + (usage.output_tokens || 0)
      + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
  const short = shortTokenCount(tokens);
  if (short) parts.push(short + ' tokens');

  if (Number.isFinite(result.bytes) && result.bytes > 0) {
    parts.push(result.bytes >= 1024 ? Math.round(result.bytes / 1024) + ' KB' : result.bytes + ' B');
  }
  if (Number.isFinite(result.searchCount) && result.searchCount > 0) {
    parts.push(result.searchCount + (result.searchCount === 1 ? ' search' : ' searches'));
  }
  return parts.join(' · ');
}

/**
 * A loose result, drawn as the answer it is.
 *
 * @param {unknown} content  what the result block carried
 * @param {{ toolUseResult?: unknown, toolName?: string|null, isError?: boolean }} [opts]
 */
function renderOrphanResult(content, opts = {}) {
  const raw = opts.toolUseResult;
  const name = opts.toolName
    || toolFromResult(raw)
    || (EXIT_CODE.test(typeof content === 'string' ? content : '') ? 'Bash' : null);

  // An answer to one of WootonPad's own tools is still its card: what the
  // answer names becomes the subjects, and the call's input is what is missing.
  if (isWootonTool(name) || isServiceTool(name)) {
    const card = renderCallCard({ name, input: {} }, { orphan: true });
    card.classList.add('is-orphan');
    const payload = { content, isError: !!opts.isError };
    applyToolResult(card, payload);
    if (opts.toolUseId) card.dataset.orphanFor = opts.toolUseId;
    if (opts.isError) card.dataset.orphanError = '1';
    orphanPayloads.set(card, payload);
    return card;
  }

  const cost = resultCost(raw);

  // The reason it is here at all: the call is real and it is in the part of the
  // session above this window. Saying so beats leaving it unexplained.
  const why = name ? 'answer to a call above' : 'answer to a call above — tool unknown';
  const summary = '<span class="jsonl-tool-detail">'
    + escHtml([why, cost].filter(Boolean).join(' · '))
    + '</span>';

  const body = document.createElement('div');
  renderToolResult(content, body);

  const el = toolBlock(
    (name && TOOL_ICON[name]) || 'wrench',
    name ? `${name} result` : 'Tool result',
    summary,
    body.children.length ? body : null,
  );
  el.classList.add('jsonl-tool-block--orphan');
  // Output with no command above it is still shell output. One pane instead of
  // two, which is the honest shape: the line that was typed is not here.
  if (name === 'Bash') el.classList.add('jsonl-tool-block--bash');
  // So it can stop being an orphan. Pages load upward, so the call this
  // answers may well arrive after it — see adoptOrphanResults.
  if (opts.toolUseId) el.dataset.orphanFor = opts.toolUseId;
  if (opts.isError) {
    el.dataset.orphanError = '1';
    markToolFailed(el, content);
  }
  // The answer as it arrived, for a card that adopts it — a card redraws the
  // text itself rather than taking this block's folded rendering of it.
  orphanPayloads.set(el, { content, isError: !!opts.isError, patch: patchOf(raw) });
  return collapseToolBlock(el);
}

/** @type {WeakMap<HTMLElement, { content: unknown, isError: boolean }>} */
const orphanPayloads = new WeakMap();

/**
 * Give every loose result back to its call, once the call is on screen.
 *
 * History is paged in upward, so the two halves of a pair arrive in the wrong
 * order: the window holding the result is painted first, and the window holding
 * the call is prepended above it one scroll later. At that moment the loose
 * block stops being loose — the thing it is an answer to is right there — and
 * leaving it at the bottom of the turn is the same anonymous row it was before.
 *
 * Run after anything that inserts into the transcript. Costs one selector over
 * the loose blocks, of which a page has none or one.
 */
function adoptOrphanResults(container) {
  if (!container) return;
  for (const orphan of container.querySelectorAll('[data-orphan-for]')) {
    const id = orphan.dataset.orphanFor;
    const call = container.querySelector(`[data-tool-use-id="${CSS.escape(id)}"]`);
    if (!call || !call.classList.contains('jsonl-tool-block')) continue;

    if (call.dataset.wtool || call.dataset.fileChange) {
      // A card and an edit draw the answer themselves, from the answer as it came.
      applyToolResult(call, orphanPayloads.get(orphan)
        || { content: orphan.textContent || '', isError: !!orphan.dataset.orphanError });
      const entry = orphan.parentElement;
      orphan.remove();
      if (entry?.classList.contains('jsonl-entry') && !entry.children.length) entry.remove();
      continue;
    }

    // The call may already be folded, in which case its body is a string and
    // the move goes through a scratch node — see withToolContent.
    const text = withToolContent(call, (target) => {
      for (const node of Array.from(orphan.querySelector('.jsonl-tool-content')?.childNodes || [])) {
        target.appendChild(node);
      }
      return target.textContent || '';
    });
    if (orphan.dataset.orphanError) markToolFailed(call, text);
    else markReadSize(call, orphanPayloads.get(orphan)?.content);
    markToolShots(call);
    if (!call.classList.contains('jsonl-tool-block--foldable')) collapseToolBlock(call);

    // The block was wrapped in an entry of its own; an entry with nothing left
    // in it is a blank line in the transcript.
    const entry = orphan.parentElement;
    orphan.remove();
    if (entry?.classList.contains('jsonl-entry') && !entry.children.length) entry.remove();
  }
  joinToolRuns(container);
  joinCardRuns(container);
}

/**
 * One run of calls, one frame: what stood between two halves of it — a loose
 * answer since given back, the edge of a page of history — is gone. Into the
 * later half: it is the one a page loaded above is held in place by, and the
 * one that says when the run ended.
 */
function joinToolRuns(container) {
  for (const entry of Array.from(container.children)) {
    const group = groupOfEntry(entry);
    const next = group && groupOfEntry(entry.nextElementSibling);
    if (!next) continue;
    next.prepend(...group.childNodes);
    entry.remove();
  }
}

/**
 * A prompt the files can be put back to: a button on its corner, shown while
 * the pointer is over it. What it does is the chat's — see rewindTo.
 */
function markRewindable(el, uuid) {
  const button = wtoolPart('button', 'jsonl-rewind');
  button.type = 'button';
  button.dataset.rewind = uuid;
  button.dataset.tooltip = 'Put files back to before this message';
  button.setAttribute('aria-label', 'Put files back to before this message');
  button.append(makeIcon('rotate-ccw', 12));
  el.append(button);
}

/**
 * The prompt just sent, echoed into the transcript.
 *
 * One entry, images above the sentence — the shape `renderJsonlEntry` builds
 * for the same message once the CLI has written it to disk. Without this the
 * echo was one bubble per block, so a prompt with a screenshot in it looked
 * like two messages until the chat was reopened and then like one.
 *
 * @param {{ text: string, images?: Array<{ mediaType: string, data: string }>, at?: number }} prompt
 */
function renderUserPrompt(prompt) {
  const frag = document.createDocumentFragment();
  const el = document.createElement('div');
  el.className = 'jsonl-entry jsonl-user';

  for (const image of prompt.images || []) {
    el.appendChild(makeChatImage(`data:${image.mediaType};base64,${image.data}`, 'jsonl-msgimage'));
  }
  const text = String(prompt.text || '').trim();
  if (text) {
    const body = document.createElement('div');
    body.className = 'jsonl-text';
    setRichText(body, text);
    decorateMentions(body);
    el.appendChild(body);
  }

  appendWhen(el, prompt.at);
  // Every entry records when it was, whether or not it shows it — the day
  // separators are placed off this.
  if (prompt.at != null) el.dataset.ts = String(prompt.at);
  frag.appendChild(el);
  return frag;
}

export {
  escHtml,
  renderJsonlText,
  collapseToolBlock,
  applyToolResult,
  adoptOrphanResults,
  // Exported for their own tests: they are the only part of the orphan block
  // that is a decision rather than markup.
  toolFromResult,
  resultCost,
  unwrapResult, readSize,
  renderUserPrompt,
  mergeLocalCommandEntries,
  refreshWhen,
  dayKey,
  refreshDayMarkers,
  groupOfEntry,
  mergeToolGroups,
  mergeSlashOutput,
  refreshStamps,
  markToolDuration,
};

// ── ViewItem bridge ───────────────────────────────────────────────
// message-normalizer.ts turns one stream message into a list of ViewItems;
// this turns those into the same nodes the transcript viewer builds by hand.
// The normalizer decides *what* a message is — including that it is something
// this build has never seen — and this decides what it looks like.

/** An unrecognised message, rendered so it cannot be missed. */
function renderUnknown(item) {
  const el = document.createElement('div');
  el.className = 'jsonl-entry jsonl-assistant';
  let raw;
  try { raw = JSON.stringify(item.raw, null, 2); } catch { raw = String(item.raw); }
  const box = makeCollapsible('jsonl-unknown', `Unknown message · ${item.label}`, raw, false);
  el.appendChild(box);
  return el;
}

/**
 * What the memory supervisor pulled into the turn.
 *
 * The one thing in a transcript that shaped the answer without appearing in the
 * conversation: without this the reply just knows something, and there is
 * nothing on screen saying where from. A file-backed memory arrives as a path
 * with no body — the CLI expects the renderer to lazy-load it — so the path is
 * a chip that opens the file in the side panel, which is the same gesture as
 * any other file in the transcript.
 */
function renderMemory(item) {
  const el = document.createElement('div');
  el.className = 'jsonl-entry jsonl-assistant';

  const box = document.createElement('div');
  box.className = 'jsonl-memory';

  const head = document.createElement('div');
  head.className = 'jsonl-memory__head';
  head.appendChild(makeIcon('brain', 12));
  const label = document.createElement('span');
  label.textContent = item.mode === 'synthesize'
    ? 'Recalled from memory, summarised'
    : `Recalled from memory · ${item.memories.length}`;
  head.appendChild(label);
  box.appendChild(head);

  for (const memory of item.memories) {
    const row = document.createElement('div');
    row.className = 'jsonl-memory__item';

    if (memory.scope) {
      const scope = document.createElement('span');
      scope.className = 'jsonl-memory__scope';
      scope.textContent = memory.scope;
      row.appendChild(scope);
    }

    // A synthesis has no file behind it — the sentinel path is bookkeeping, not
    // somewhere to go — so only a real one becomes a chip.
    const synthetic = memory.path.startsWith('<synthesis:');
    if (synthetic) {
      const name = document.createElement('span');
      name.className = 'jsonl-memory__name';
      name.textContent = 'synthesised';
      row.appendChild(name);
    } else {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'jsonl-mention jsonl-mention--file';
      chip.dataset.mentionFile = memory.path;
      chip.title = memory.path;
      chip.textContent = memory.path.split('/').pop() || memory.path;
      row.appendChild(chip);
    }

    if (memory.content) {
      row.appendChild(makeCollapsible('jsonl-memory__body', 'Show', memory.content, false));
    }
    box.appendChild(row);
  }

  el.appendChild(box);
  return el;
}

/**
 * An aside from the session about itself.
 *
 * `info` and `warn` stay one quiet line — they are asides. An error is not: a
 * CLI that would not launch or a turn that could not run is the most important
 * thing in the transcript, and it was being drawn smaller than the sentence
 * above it. So that one gets a box and an icon, and says what it is.
 */
function renderNotice(item) {
  const el = document.createElement('div');
  el.className = 'jsonl-entry jsonl-meta-entry jsonl-notice jsonl-notice--' + item.level;
  if (item.level !== 'error') {
    el.textContent = item.text;
    return el;
  }

  const head = document.createElement('div');
  head.className = 'jsonl-notice__head';
  head.appendChild(makeIcon('triangle-alert', 13));
  const label = document.createElement('span');
  label.textContent = 'Session error';
  head.appendChild(label);

  const body = document.createElement('div');
  body.className = 'jsonl-notice__body';
  body.textContent = item.text;

  el.append(head, body);
  return el;
}

/** Agent's id → what it was sent to do, for its report to be called by. */
const agentTitles = new Map();

/** Tasks the stream has said are running on their own. */
const backgroundTasks = new Set();

function noteLaunchedAgent(entry) {
  if (entry?.subtype === 'task_started') {
    if (entry.is_backgrounded) backgroundTasks.add(entry.task_id);
    if (entry.task_type !== 'local_agent') return;
  }
  // Sent to the background while it ran.
  if (entry?.subtype === 'task_updated' && entry.patch?.is_backgrounded) backgroundTasks.add(entry.task_id);
  const agent = launchedAgent(entry);
  if (agent) agentTitles.set(agent.id, agent.title);
}

/** To the agent's own transcript — the view Background tasks opens. */
function openAgentButton(id) {
  // In a head that is a button itself, so not one of its own.
  const el = wtoolPart('span', 'jsonl-tool-live__act sbx-agent-open', 'Open');
  el.setAttribute('role', 'button');
  el.dataset.openAgent = id;
  return el;
}

const AGENT_MESSAGE_LABELS = { report: 'Subagent report', task: 'Background task', message: 'Message from a session', injected: 'Instructions' };
const AGENT_MESSAGE_ICONS = { task: 'terminal', injected: 'file-text' };

/**
 * What another agent told this session — see agent-message.js. Not the user's
 * message, whatever the transcript says: a row on Claude's side, with the text
 * folded under it.
 */
function renderAgentMessage(msg, at) {
  const el = document.createElement('div');
  el.className = 'jsonl-entry jsonl-assistant';
  el.appendChild(renderAgentCard(msg));
  appendWhen(el, at);
  return el;
}

// ── Work that runs ────────────────────────────────────────────────

/**
 * Under the rows of calls that are running: what each is doing, and the ways to
 * stop waiting for it. `tasks` is everything that runs now — session-tasks.js.
 *
 * @param {HTMLElement} container
 * @param {Array<object>} tasks
 * @param {(toolUseId: string) => HTMLElement|null} nodeOf
 */
function paintTasks(container, tasks, nodeOf) {
  const live = new Map(tasks.map(t => [t.toolUseId, t]));
  for (const strip of container.querySelectorAll('.jsonl-tool-live')) {
    if (!live.has(strip.dataset.call)) strip.remove();
  }
  for (const task of tasks) {
    const row = task.toolUseId && nodeOf(task.toolUseId);
    const header = row?.querySelector(':scope > .jsonl-tool-header');
    if (!header) continue;
    let strip = row.querySelector(':scope > .jsonl-tool-live');
    if (!strip) {
      strip = wtoolPart('div', 'jsonl-tool-live');
      strip.dataset.call = task.toolUseId;
      strip.append(wtoolPart('span', 'jsonl-tool-live__dot'), wtoolPart('span', 'jsonl-tool-live__doing'), wtoolPart('span', 'jsonl-tool-live__facts'));
      header.after(strip);
    }
    strip.children[1].textContent = task.doing || (task.background ? 'Running in the background' : 'Running');
    strip.children[2].textContent = [
      task.toolUses ? `${task.toolUses} tool${task.toolUses === 1 ? '' : 's'}` : '',
      task.tokens ? `${shortTokenCount(task.tokens)} tokens` : '',
    ].filter(Boolean).join(' · ');
    // The one that holds the turn up can be let go of; the one behind it, ended.
    const action = task.background ? 'stop' : 'background';
    if (strip.dataset.action !== action) {
      strip.dataset.action = action;
      strip.querySelector('button.jsonl-tool-live__act')?.remove();
      const button = wtoolPart('button', 'jsonl-tool-live__act', task.background ? 'Stop' : 'Move to background');
      button.type = 'button';
      button.dataset[task.background ? 'stopTask' : 'backgroundCall'] = task.background ? task.id : task.toolUseId;
      if (task.kind === 'agent' && !strip.querySelector('.sbx-agent-open')) strip.append(openAgentButton(task.id));
      strip.append(button);
    }
  }
}

/** Tokens the conversation had before the compact whose summary comes next. */
let compactedFrom = 0;

function noteCompact(record) {
  compactedFrom = record?.preTokens || record?.compactMetadata?.preTokens || record?.compact_metadata?.pre_tokens || 0;
}

/** Where the conversation was compacted; what it was compacted into is under it. */
function renderCompact(msg) {
  const el = wtoolPart('div', 'jsonl-entry jsonl-compacted');
  const head = wtoolPart('button', 'sbx-agentmsg__head jsonl-compacted__head');
  head.type = 'button';
  head.setAttribute('aria-expanded', 'false');
  head.append(wtoolPart('span', 'jsonl-compacted__label', 'Compacted session'));
  if (compactedFrom) head.append(wtoolPart('span', 'jsonl-compacted__from', `from ${shortTokenCount(compactedFrom)} tokens`));
  head.append(makeIcon('chevron-down', 12));
  compactedFrom = 0;
  const body = wtoolPart('div', 'sbx-agentmsg__body jsonl-compacted__body jsonl-text');
  setRichText(body, msg.body);
  body.hidden = true;
  el.append(head, body);
  return el;
}

function renderAgentCard(msg) {
  const card = wtoolPart('div', `sbx-agentmsg${msg.status === 'failed' ? ' is-failed' : ''}`);
  // One with nothing under it is a line, not a control.
  const head = wtoolPart(msg.body ? 'button' : 'div', msg.body ? 'sbx-agentmsg__head' : 'sbx-agentmsg__line');
  const title = msg.title || agentTitles.get(msg.from) || '';
  if (msg.from && msg.title) agentTitles.set(msg.from, msg.title);
  head.append(makeIcon(AGENT_MESSAGE_ICONS[msg.kind] || 'bot', 13), wtoolPart('span', 'sbx-agentmsg__label', AGENT_MESSAGE_LABELS[msg.kind]));
  if (title) head.append(wtoolPart('span', 'sbx-agentmsg__title', title));
  else if (msg.body) head.append(wtoolPart('span', 'sbx-agentmsg__preview', previewLine(msg.body, 140)));
  const facts = [
    msg.status && msg.status !== 'completed' ? msg.status : '',
    msg.tokens ? `${Math.round(msg.tokens / 1000)}k tokens` : '',
    msg.durationMs < 60000 ? (msg.durationMs && formatDuration(msg.durationMs)) : `${Math.round(msg.durationMs / 60000)}m`,
  ].filter(Boolean).join(' · ');
  if (facts) head.append(wtoolPart('span', 'sbx-agentmsg__facts', facts));
  if (msg.kind === 'report' && msg.from) head.append(openAgentButton(msg.from));
  card.appendChild(head);
  if (msg.body) {
    head.type = 'button';
    head.setAttribute('aria-expanded', 'false');
    head.append(makeIcon('chevron-down', 12));
    const body = wtoolPart('div', 'sbx-agentmsg__body jsonl-text');
    setRichText(body, msg.body);
    body.hidden = true;
    card.appendChild(body);
  }
  return card;
}

/**
 * Where a turn was stopped. The CLI writes it down as something the user said;
 * it is something they did.
 */
function renderStopped(at) {
  const el = document.createElement('div');
  el.className = 'jsonl-entry jsonl-stopped';
  const label = document.createElement('span');
  label.className = 'jsonl-stopped__label';
  label.append(makeIcon('square-stop', 11), 'Stopped by you');
  appendWhen(label, at);
  el.appendChild(label);
  return el;
}

/**
 * @param {Array} items      ViewItems from normalize()
 * @param {Map}   [toolResults] tool_use_id → result, so a call and its result
 *                            render as one block the way the transcript does
 * @param {{ foldTools?: boolean, at?: number }} [opts] `at` is the time these
 *                            items arrived; passing it stamps the messages.
 * @returns {DocumentFragment}
 */
function renderViewItems(items, toolResults, opts) {
  const fold = !!opts?.foldTools;
  const at = opts?.at;
  const frag = document.createDocumentFragment();
  for (const item of items) {
    switch (item.kind) {
      case 'text': {
        if (item.role === 'user' && isInterruptLine(item.text)) {
          frag.appendChild(renderStopped(at));
          break;
        }
        const fromAgent = item.role === 'user' && agentEnvelope(item.text);
        if (fromAgent) {
          if (fromAgent.kind !== 'receipt') frag.appendChild(renderAgentMessage(fromAgent, at));
          break;
        }
        // Live, a slash command arrives as its envelopes — the caveat, the
        // invocation, then the output, each its own message. The same three
        // records mergeLocalCommandEntries folds together when read off disk.
        const envelope = localCommandEnvelope(item.text);
        if (envelope) {
          if (envelope.kind === 'caveat') break;     // plumbing, not a message
          if (envelope.kind === 'output' && /^Compacted\b/.test(envelope.text)) break;   // renderCompact has said it
          const block = envelope.kind === 'call'
            ? renderSlashCall(envelope)
            : Object.assign(document.createElement('div'), { className: 'jsonl-slash' });
          if (envelope.kind === 'output') {
            block.appendChild(makeSlashOutput(envelope.text, envelope.isError));
          }
          const entry = asEntry(block);
          appendWhen(entry, at);
          frag.appendChild(entry);
          break;
        }
        if (item.injected || (item.role === 'user' && compactSummary(item.text))) {
          const injected = injectedText(item.text);
          if (injected?.kind === 'compact') frag.appendChild(renderCompact(injected));
          else if (injected) openToolGroup(frag).appendChild(renderAgentCard(injected));
          break;
        }
        const el = document.createElement('div');
        el.className = 'jsonl-entry ' + (item.role === 'user' ? 'jsonl-user' : 'jsonl-assistant');
        const text = document.createElement('div');
        text.className = 'jsonl-text';
        setRichText(text, item.text.trim());
        // A path or a command only becomes a chip in what the user wrote — see
        // ABSOLUTE_KINDS for why an answer still gets the other two.
        decorateMentions(text, item.role === 'user' ? undefined : ABSOLUTE_KINDS);
        el.appendChild(text);
        appendWhen(el, at);
        frag.appendChild(el);
        break;
      }
      case 'thinking': {
        // A row in the run of calls, as it is read off disk — so a turn that
        // alternates reasoning and commands stays one framed block, and the
        // next call's message merges into it (mergeToolGroups).
        openToolGroup(frag).appendChild(makeThinking(item.text, false));
        break;
      }
      case 'tool_use': {
        // A question is not a step in the work, it is the work stopping to ask
        // — so it breaks the run of calls rather than joining it.
        const ask = item.name === 'AskUserQuestion' ? renderAskRecord(item.input) : null;
        if (ask) {
          const el = document.createElement('div');
          el.className = 'jsonl-entry jsonl-assistant';
          if (item.id) {
            ask.dataset.toolUseId = item.id;
            // The answer is already written into the record when the input
            // carries it; folding the result in as well would say it twice.
            if (askIsAnswered(item.input)) toolResults?.delete(item.id);
          }
          el.appendChild(ask);
          appendWhen(el, at);
          frag.appendChild(el);
          break;
        }
        // The workspace assistant acting on the app. Also its own entry rather
        // than a row in the run — see renderWootonCard.
        if (isCardCall(item.name, item.input)) {
          const card = renderCallCard({ name: item.name, input: item.input, id: item.id }, { at });
          if (item.id && toolResults?.has(item.id)) {
            applyToolResult(card, toolResults.get(item.id));
            toolResults.delete(item.id);
          }
          frag.appendChild(wootonEntry(card));
          break;
        }
        const toolEl = renderToolUse({ name: item.name, input: item.input, id: item.id });
        if (item.id) toolEl.dataset.toolUseId = item.id;
        if (item.id && toolResults && toolResults.has(item.id)) {
          applyToolResult(toolEl, toolResults.get(item.id));
          toolResults.delete(item.id);
        }
        // A run of calls is one operation — "read three files, then edit them"
        // — so it is drawn as one framed block rather than as N loose rows
        // scattered between two sentences.
        openToolGroup(frag).appendChild(fold ? collapseToolBlock(toolEl) : toolEl);
        break;
      }
      case 'tool_result': {
        // Already folded into its call above when the pair was seen together.
        if (item.toolUseId && toolResults && !toolResults.has(item.toolUseId)) break;
        const el = document.createElement('div');
        el.className = 'jsonl-entry jsonl-assistant';
        const orphan = renderOrphanResult(item.content, {
          toolUseId: item.toolUseId,
          toolName: opts?.toolNames?.get(item.toolUseId) || null,
          isError: item.isError,
        });
        el.appendChild(orphan);
        if (orphan.dataset.wtool) el.classList.add('sbx-wtool-entry');
        frag.appendChild(el);
        break;
      }
      case 'image': {
        const el = document.createElement('div');
        // A pasted screenshot belongs on the user's side of the transcript; one
        // Claude sent belongs on its own.
        el.className = 'jsonl-entry ' + (item.role === 'user' ? 'jsonl-user' : 'jsonl-assistant');
        el.appendChild(makeChatImage(`data:${item.mediaType};base64,${item.data}`, 'jsonl-msgimage'));
        appendWhen(el, at);
        frag.appendChild(el);
        break;
      }
      // The invocation, echoed locally the moment it is sent. Synthesised by
      // the view, not by the normalizer: the CLI writes the `<command-name>`
      // envelope to the transcript but never streams it, so live this is the
      // only record that the command was run — and without it the history and
      // the live view drew the same command two different ways.
      case 'command_call': {
        const entry = asEntry(renderSlashCall(item));
        appendWhen(entry, at);
        frag.appendChild(entry);
        break;
      }
      case 'command_output': {
        const block = document.createElement('div');
        block.className = 'jsonl-slash';
        block.appendChild(makeSlashOutput(item.text, item.isError));
        const entry = asEntry(block);
        appendWhen(entry, at);
        frag.appendChild(entry);
        break;
      }
      case 'memory':
        frag.appendChild(renderMemory(item));
        break;
      case 'task_end':
        // One that was waited for has its answer in its call.
        if (backgroundTasks.delete(item.message.task_id)) {
          frag.appendChild(renderAgentMessage(finishedTask(item.message, agentTitles.get(item.message.task_id)), at));
        }
        break;
      case 'notice':
        frag.appendChild(renderNotice(item));
        break;
      case 'unknown':
        frag.appendChild(renderUnknown(item));
        break;
      // 'delta', 'usage', 'silent' and 'turn_end' change the view's state
      // rather than adding to the transcript; the caller handles them.
      default:
        break;
    }
  }
  // Every entry carries when it arrived, not only the ones showing a stamp:
  // the day separators are placed off this, and a run of tool calls between two
  // midnights still belongs to a day.
  if (at != null) {
    for (const el of frag.children) if (!el.dataset.ts) el.dataset.ts = String(at);
  }
  return frag;
}

// ── Transcript entries ────────────────────────────────────────────
// One line of a `.jsonl` as it sits on disk. The chat view uses this to paint
// a session's history before it starts receiving live messages, so a session
// opened in the new view reads back exactly as it does in the old one.

function renderJsonlEntry(entry, toolResultMap, opts) {
  if (entry._localCmd) {
    return renderLocalCommand(entry._localCmd);
  }

  if (entry._localSlash) {
    const call = entry._localSlash;
    // The line across the chat has said it.
    const said = (call.output || '').trim();
    if (call.name === 'compact' ? !said || /^Compacted\b/.test(said) : !call.name && /^Compacted\b/.test(said)) return null;
    // A window that starts mid-command has the output and not the invocation.
    let block;
    if (call.name) {
      block = renderSlashCall(call);
    } else {
      block = document.createElement('div');
      block.className = 'jsonl-slash';
    }
    if (call.output) block.appendChild(makeSlashOutput(call.output, call.isError));
    const el = asEntry(block);
    if (opts?.timestamps && entry.timestamp) {
      const ms = new Date(entry.timestamp).getTime();
      if (Number.isFinite(ms)) el.dataset.ts = String(ms);
      appendWhen(el, entry.timestamp);
    }
    return el;
  }

  const ts = entry.timestamp;
  const timeStr = ts ? new Date(ts).toLocaleTimeString() : '';

  // The CLI writes the title again after every turn, changed or not, to keep it
  // near the end of the file. It is in the header; here it is nobody's message.
  if (entry.type === 'custom-title') return null;

  if (entry.subtype === 'compact_boundary') { noteCompact(entry); return null; }

  if (entry.type === 'system') {
    const div = document.createElement('div');
    div.className = 'jsonl-entry jsonl-meta-entry';
    if (entry.subtype === 'turn_duration') {
      div.innerHTML = '<span class="jsonl-meta-icon">&#9201;</span> Turn duration: <strong>' + formatDuration(entry.durationMs) + '</strong>'
        + (timeStr ? ' <span class="jsonl-ts">' + timeStr + '</span>' : '');
    } else if (entry.subtype === 'local_command') {
      // Reached only when the entries were not merged first — the raw
      // transcript viewer. The envelope still has to come off, or the row
      // reads "Command: <local-command-stdout>…" with the whole output in it.
      const envelope = localCommandEnvelope(entry.content);
      if (envelope?.kind === 'output') {
        const block = document.createElement('div');
        block.className = 'jsonl-slash';
        block.appendChild(makeSlashOutput(envelope.text, envelope.isError));
        return asEntry(block);
      }
      const cmd = envelope?.kind === 'call' ? `/${envelope.name}` : entry.content || 'unknown';
      div.innerHTML = '<span class="jsonl-meta-icon">$</span> Command: <code class="jsonl-inline-code">' + escHtml(cmd) + '</code>'
        + (timeStr ? ' <span class="jsonl-ts">' + timeStr + '</span>' : '');
    } else {
      return null;
    }
    return div;
  }

  if (entry.type === 'progress') {
    const data = entry.data;
    if (!data || typeof data !== 'object') return null;
    if (data.type === 'bash_progress') {
      const div = document.createElement('div');
      div.className = 'jsonl-entry jsonl-meta-entry';
      const elapsed = data.elapsedTimeSeconds ? ` (${data.elapsedTimeSeconds}s, ${data.totalLines || 0} lines)` : '';
      div.innerHTML = '<span class="jsonl-meta-icon">&#9658;</span> Bash output' + escHtml(elapsed);
      if (data.output || data.fullOutput) {
        const output = data.fullOutput || data.output || '';
        div.appendChild(makeCollapsible('jsonl-tool-result', 'Output', output, true));
      }
      return div;
    }
    return null;
  }

  let role = null;
  let contentBlocks = null;

  if (entry.type === 'user' || (entry.type === 'message' && entry.role === 'user')) {
    role = 'user';
    contentBlocks = entry.message?.content || entry.content;
  } else if (entry.type === 'assistant' || (entry.type === 'message' && entry.role === 'assistant')) {
    role = 'assistant';
    contentBlocks = entry.message?.content || entry.content;
  } else {
    return null;
  }

  if (!contentBlocks) return null;
  if (typeof contentBlocks === 'string') {
    contentBlocks = [{ type: 'text', text: contentBlocks }];
  }
  if (!Array.isArray(contentBlocks)) return null;

  if (role === 'user' && contentBlocks.length === 1 && isInterruptLine(contentBlocks[0]?.text)) {
    const el = renderStopped(opts?.timestamps ? ts : null);
    if (ts) el.dataset.ts = String(new Date(ts).getTime());
    return el;
  }

  if (role === 'user') noteLaunchedAgent(entry);
  // A person may paste one of these; the record says when it was a person.
  const only = role === 'user' && contentBlocks.length === 1 && contentBlocks[0]?.type === 'text' ? contentBlocks[0] : null;
  let fromAgent = only && entry.origin?.kind !== 'human' && agentEnvelope(only.text);
  // A picture's record is meta too, and a command's output is drawn as one.
  if (only && entry.isCompactSummary) fromAgent = compactSummary(only.text);
  if (!fromAgent && only && entry.isMeta && !only._localCmd && !/^\s*\[Image: source:/.test(only.text || '')) {
    fromAgent = injectedText(only.text);
    if (!fromAgent) return null;
  }
  if (fromAgent?.kind === 'receipt') return null;
  if (fromAgent) {
    let el;
    if (fromAgent.kind === 'compact') {
      el = renderCompact(fromAgent);
    } else if (fromAgent.kind === 'injected') {
      // A skill's text follows the call that asked for it: a row of that run.
      el = document.createElement('div');
      openToolGroup(el).appendChild(renderAgentCard(fromAgent));
      el = el.firstElementChild;
    } else {
      el = renderAgentMessage(fromAgent, opts?.timestamps ? ts : null);
    }
    if (ts) el.dataset.ts = String(new Date(ts).getTime());
    return el;
  }

  contentBlocks = mergeLocalCommandBlocks(contentBlocks);

  const isToolResultOnly = role === 'user' && Array.isArray(contentBlocks) &&
    contentBlocks.every(b => b.type === 'tool_result');
  const visualRole = isToolResultOnly ? 'assistant' : role;

  const div = document.createElement('div');
  div.className = 'jsonl-entry ' + (visualRole === 'user' ? 'jsonl-user' : 'jsonl-assistant');

  // A run of calls inside one message is one framed block, exactly as it is in
  // the live view — `group` is the one currently open, reset by anything that
  // is not a call.
  let group = null;
  const intoGroup = (node) => {
    if (!group) {
      group = document.createElement('div');
      group.className = 'jsonl-toolgroup';
      div.appendChild(group);
    }
    group.appendChild(node);
  };

  for (const block of contentBlocks) {
    // Reasoning between calls is part of the same run — "look, think, look
    // again" is one step in the work, not three — so it joins the frame
    // rather than breaking it.
    if (block.type !== 'tool_use' && block.type !== 'thinking') group = null;
    if (block.type === 'thinking' && block.thinking) {
      intoGroup(makeThinking(block.thinking, false));
    } else if (block.type === 'text' && block.text && block.text.trim()) {
      if (block._localCmd) {
        div.appendChild(renderLocalCommand(block._localCmd));
        continue;
      }
      const imgMatch = block.text.trim().match(/^\[Image:\s*source:\s*([^\]]+)\]$/);
      if (imgMatch) {
        div.appendChild(makeChatImage('file://' + imgMatch[1].trim(), 'jsonl-msgimage'));
        continue;
      }
      const textEl = document.createElement('div');
      textEl.className = 'jsonl-text';
      setRichText(textEl, block.text.trim());
      decorateMentions(textEl, visualRole === 'user' ? undefined : ABSOLUTE_KINDS);
      div.appendChild(textEl);
    } else if (block.type === 'tool_use') {
      // A question is drawn as the dialog it was, not as a call — see
      // renderAskRecord. It also breaks the run of calls around it.
      const ask = block.name === 'AskUserQuestion' ? renderAskRecord(block.input) : null;
      if (ask) {
        group = null;
        if (block.id) ask.dataset.toolUseId = block.id;
        if (block.id && toolResultMap?.has(block.id)) {
          const answered = askIsAnswered(block.input);
          const result = toolResultMap.get(block.id);
          toolResultMap.delete(block.id);
          // The answer is already written into the record when the input
          // carries it; folding the result in too would say it twice. When it
          // does not, the result is the only record of what was answered.
          if (!answered) renderToolResult(result, toolContent(ask));
        }
        div.appendChild(ask);
        continue;
      }
      // One of WootonPad's own tools: a card, out of the run like the question
      // above — see renderWootonCard.
      if (isCardCall(block.name, block.input)) {
        group = null;
        const card = renderCallCard(block, { at: ts ? new Date(ts).getTime() : undefined });
        if (block.id && toolResultMap?.has(block.id)) {
          const resultData = toolResultMap.get(block.id);
          toolResultMap.delete(block.id);
          applyToolResult(card, resultData);
        }
        const ended = block.id && opts?.toolTimes ? opts.toolTimes.get(block.id) : null;
        if (ended && ts) markToolDuration(card, new Date(ended).getTime() - new Date(ts).getTime());
        div.appendChild(card);
        continue;
      }
      const toolEl = renderToolUse(block);
      if (block.id) toolEl.dataset.toolUseId = block.id;
      if (block.id && toolResultMap && toolResultMap.has(block.id)) {
        const resultData = toolResultMap.get(block.id);
        toolResultMap.delete(block.id);
        applyToolResult(toolEl, resultData);
      }
      // Read back off disk, a call's duration is the gap between the entry that
      // made it and the entry that carried the result — see renderWindow.
      const ended = block.id && opts?.toolTimes ? opts.toolTimes.get(block.id) : null;
      if (ended && ts) markToolDuration(toolEl, new Date(ended).getTime() - new Date(ts).getTime());
      intoGroup(opts?.foldTools ? collapseToolBlock(toolEl) : toolEl);
    } else if (block.type === 'image' && block.source?.data) {
      // A screenshot the user pasted into the prompt. It sits in the same
      // record as the sentence it came with — see the CLI's own transcript —
      // so it renders inside this entry rather than as one of its own.
      const mediaType = block.source.media_type || 'image/png';
      div.appendChild(makeChatImage(`data:${mediaType};base64,${block.source.data}`, 'jsonl-msgimage'));
    } else if (block.type === 'tool_result') {
      if (block.tool_use_id && toolResultMap && !toolResultMap.has(block.tool_use_id)) continue;
      // The call is in the page above this window. `toolUseResult` sits on the
      // entry rather than on the block, and its shape is what names the tool.
      div.appendChild(renderOrphanResult(block.content || block.output || '', {
        toolUseId: block.tool_use_id,
        toolUseResult: entry.toolUseResult,
        toolName: opts?.toolNames?.get(block.tool_use_id) || null,
        isError: block.is_error === true,
      }));
    }
  }

  if (!div.children.length) return null;
  if (visualRole === 'user' && entry.uuid && !entry.isMeta) markRewindable(div, entry.uuid);
  // An entry that is only WootonPad cards is spaced as one — see wootonEntry.
  if (Array.from(div.children).every(child => child.classList.contains('sbx-wtool'))) {
    div.classList.add('sbx-wtool-entry');
  }
  if (opts?.timestamps && ts) {
    const ms = new Date(ts).getTime();
    // Every entry records when it was, for the day separators; only prose shows
    // it — the turn a row of tool calls belongs to is already stamped, and
    // repeating it on every call is noise. An image with no sentence is still a
    // message someone sent, so it is stamped too.
    if (Number.isFinite(ms)) div.dataset.ts = String(ms);
    if (div.querySelector('.jsonl-text, .jsonl-msgimage')) appendWhen(div, ts);
  }
  return div;
}


export { renderJsonlEntry, noteLaunchedAgent, noteCompact, paintTasks, markRewindable, shrink, openLightbox };

export { renderViewItems, joinCardRuns };
