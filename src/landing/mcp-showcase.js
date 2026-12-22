// The "Styled MCP responses" tab: calls and answers in the shape the servers
// send them, all of it invented. Nothing here says how a card looks: the chat's
// own renderer draws them (McpShowcase.vue), so a card changed in the app is
// changed on the page.

import { MORE_SERVICES } from './mcp-showcase-services.js';

const now = Date.now();
const HOUR = 3600e3;
const ago = hours => new Date(now - hours * HOUR).toISOString();
const stamp = hours => String((now - hours * HOUR) / 1000);

/** `day` days from today at `time`, as a calendar writes it. */
function at(day, time) {
  const date = new Date(now);
  const [hours, minutes] = time.split(':').map(Number);
  date.setDate(date.getDate() + day);
  date.setHours(hours, minutes, 0, 0);
  return { dateTime: date.toISOString() };
}

/** `days` from today, as a date alone. */
const day = days => new Date(now + days * 24 * HOUR).toLocaleDateString('sv');

// ── Jira ──────────────────────────────────────────────────────────

const issue = (key, summary, status, category, assignee, more = {}) => ({
  key,
  fields: {
    summary,
    status: { name: status, statusCategory: { name: category } },
    assignee: assignee && { displayName: assignee },
    ...more,
  },
});

// ── Gmail ─────────────────────────────────────────────────────────

const names = {
  'ann@acme.example': 'Ann Lee', 'ci@acme.example': 'Acme CI', 'max@acme.example': 'Max Stone',
  'billing@cloud.example': 'Cloud Billing', 'me@acme.example': 'Demo User',
};
const letter = (sender, subject, snippet, hours, more = {}) => ({
  sender, subject, snippet, date: ago(hours),
  toRecipients: ['me@acme.example'],
  addressDisplayNames: Object.entries(names).map(([emailAddress, displayName]) => ({ emailAddress, displayName })),
  ...more,
});
const thread = (id, count, unread, last) => ({
  id, messageCount: count, viewUrl: `https://mail.google.com/mail/#all/${id}`,
  messages: [{ ...last, labelIds: unread ? ['INBOX', 'UNREAD'] : ['INBOX'] }],
});

// ── Slack ─────────────────────────────────────────────────────────

const said = (user, channel, text, hours) => ({
  username: user, channel: { name: channel }, ts: stamp(hours), text,
  permalink: `https://acme.slack.com/archives/C1/p${Math.round(now - hours * HOUR)}`,
});

// ── Google Calendar ───────────────────────────────────────────────

const guests = (own, count) => [
  { email: 'me@acme.example', self: true, responseStatus: own },
  ...Array.from({ length: count - 1 }, (_, i) => ({ email: `guest${i + 1}@acme.example`, responseStatus: 'accepted' })),
];
const meeting = (id, summary, start, end, own, more = {}) => ({
  id, summary, start, end, attendees: guests(own, 5),
  htmlLink: `https://calendar.google.com/calendar/event?eid=${id}`, ...more,
});

// ── GitLab ────────────────────────────────────────────────────────

const SITE = 'https://gitlab.example.com';
const request = (iid, title, author, pipeline, more = {}) => ({
  id: `gid://gitlab/MergeRequest/${iid}`, iid: String(iid), title, description: '', state: 'opened', draft: false,
  webUrl: `${SITE}/acme/shop/-/merge_requests/${iid}`,
  sourceBranch: `feature/DEV-${iid}`, targetBranch: 'develop',
  createdAt: ago(30), updatedAt: ago(2), mergedAt: null, detailedMergeStatus: 'UNCHECKED', conflicts: false,
  author: { username: author.toLowerCase().replace(' ', '.'), name: author },
  reviewers: { nodes: [] }, labels: { nodes: [] },
  pipelines: {
    nodes: pipeline ? [{ iid: '1', status: pipeline, path: `/acme/shop/-/pipelines/${iid}0`, updatedAt: ago(2) }] : [],
  },
  ...more,
});

// ── Buddy ─────────────────────────────────────────────────────────

const SHOP = '/Users/demo/Projects/shop';
const BLOG = '/Users/demo/Projects/blog';
const API = '/Users/demo/Projects/api';
/** A session's line as wooton-mcp.js writes it. The ids are nobody's. */
const line = (n, title, rest) => `@session:${n.toString(16).repeat(8)}-0000-4000-8000-000000000000 — "${title}" · ${rest}`;

/**
 * @typedef {object} Example
 * @property {string} say  what was asked
 * @property {string} name  the tool as it is called
 * @property {object} input
 * @property {object|string} answer
 * @property {object[]} [content]  the answer's blocks, when it is not only text
 * @property {boolean} [isError]
 */

/** @type {{ id: string, label: string, icon: string, color: string, text: string, examples: Example[] }[]} */
export const SHOWCASE = [
  {
    id: 'jira', label: 'Jira', icon: 'square-kanban', color: '#3f7fe0',
    text: 'The issue itself: its title, status, people, dates and how the description starts, the issues it hangs on and the last comment. A search is a list.',
    examples: [
      {
        say: 'What is DEV-12 about?',
        name: 'mcp__claude_ai_Atlassian__getJiraIssue',
        input: { cloudId: 'acme.atlassian.net', issueIdOrKey: 'DEV-12' },
        answer: issue('DEV-12', 'Checkout forgets the discount code after a reload', 'In review', 'In Progress', 'Ann Lee', {
          reporter: { displayName: 'Max Stone' },
          issuetype: { name: 'Bug' }, priority: { name: 'High' }, duedate: day(2),
          customfield_10020: [{ id: 13, name: 'Shop 13', state: 'closed', boardId: 1 }, { id: 14, name: 'Shop 14', state: 'active', boardId: 1 }],
          subtasks: [
            issue('DEV-21', 'Keep the code with the cart', 'Done', 'Done'),
            issue('DEV-22', 'Test two tabs', 'Done', 'Done'),
            issue('DEV-23', 'Tell the shop team', 'To do', 'To Do'),
          ],
          attachment: [{ id: '1', filename: 'cart.png' }],
          parent: issue('DEV-4', 'New cart', 'In progress', 'In Progress'),
          issuelinks: [{ type: { inward: 'is blocked by', outward: 'blocks' }, outwardIssue: issue('DEV-20', 'Winter sale', 'To do', 'To Do') }],
          comment: { total: 1, comments: [{ author: { displayName: 'Max Stone' }, created: ago(2), body: 'It also happens when the cart is opened in a second tab.' }] },
          description: '## Steps\n\n- Add anything to the cart and enter a **discount code**\n- Reload the page\n\nThe total goes back to the full price, although the code is still in the field.',
        }),
      },
      {
        say: 'What is left in this sprint?',
        name: 'mcp__claude_ai_Atlassian__searchJiraIssuesUsingJql',
        input: { cloudId: 'acme.atlassian.net', jql: 'project = DEV AND sprint in openSprints()' },
        answer: {
          issues: [
            issue('DEV-12', 'Checkout forgets the discount code after a reload', 'In review', 'In Progress', 'Ann Lee', { priority: { name: 'High' } }),
            issue('DEV-15', 'Send the receipt in the language of the order', 'In progress', 'In Progress', 'Demo User', { duedate: day(-2) }),
            issue('DEV-18', 'Rate limit on the public search', 'To do', 'To Do', null),
            issue('DEV-9', 'Move product images to the new bucket', 'Done', 'Done', 'Max Stone'),
          ],
        },
      },
    ],
  },
  {
    id: 'repeated', label: 'Repeated calls', icon: 'layers', color: '#8a7bd8',
    text: 'One tool called several times in a row is one card. Each call is a row that opens to the card it would have been alone. One that failed is open.',
    examples: [
      {
        say: 'What are DEV-15, DEV-18 and DEV-9 about?',
        calls: [
          ['DEV-15', 'Send the receipt in the language of the order', 'In progress', 'In Progress', 'Demo User', { issuetype: { name: 'Story' }, description: 'The language is taken from the order, not from the profile.' }],
          ['DEV-18', 'Rate limit on the public search', 'To do', 'To Do', null, { issuetype: { name: 'Task' }, priority: { name: 'High' }, description: 'Search answers everyone at any rate. Limit it by address.' }],
          ['DEV-9', 'Move product images to the new bucket', 'Done', 'Done', 'Max Stone', { issuetype: { name: 'Task' } }],
        ].map(([key, ...rest]) => ({
          name: 'mcp__claude_ai_Atlassian__getJiraIssue',
          input: { cloudId: 'acme.atlassian.net', issueIdOrKey: key },
          answer: issue(key, ...rest),
        })),
      },
      {
        say: 'Start sessions for the open tasks',
        calls: [
          { name: 'mcp__wooton__create_session', input: { projectPath: SHOP, name: 'Receipt language' }, answer: 'Started.' },
          { name: 'mcp__wooton__create_session', input: { projectPath: SHOP, name: 'Search rate limit' }, answer: 'Started.' },
          { name: 'mcp__wooton__create_session', input: { projectPath: BLOG, name: 'Winter sale post' }, answer: 'The folder of this project is gone.', isError: true },
        ],
      },
      {
        say: 'Check the files I changed',
        calls: [
          { name: 'mcp__goland__get_file_problems', input: { filePath: 'internal/cart/discount.go' }, answer: [] },
          { name: 'mcp__goland__get_file_problems', input: { filePath: 'internal/cart/cart.go' }, answer: [] },
          // Still running.
          { name: 'mcp__goland__get_file_problems', input: { filePath: 'internal/cart/price.go' } },
        ],
      },
    ],
  },
  {
    id: 'gitlab', label: 'GitLab', icon: 'git-pull-request', color: '#e07b39',
    text: 'A merge request with its state, last pipeline, branches and people. What blocks the merge is said in words.',
    examples: [
      {
        say: 'How is my merge request doing?',
        name: 'mcp__gitlab__get_merge_request',
        input: { path: 'acme/shop', iid: '41' },
        answer: request(41, 'Draft: DEV-12: [cart] keep the discount code over a reload', 'Demo User', 'FAILED', {
          draft: true, sourceBranch: 'bugfix/DEV-12-discount-code',
        }),
      },
      {
        say: 'And the one Ann is waiting for?',
        name: 'mcp__gitlab__get_merge_request',
        input: { path: 'acme/shop', iid: '38' },
        answer: request(38, 'DEV-15: send the receipt in the language of the order', 'Ann Lee', 'SUCCESS', {
          sourceBranch: 'feature/DEV-15-receipt-language', detailedMergeStatus: 'MERGEABLE',
          description: 'The language is taken from the order and no longer from the profile.\n\n- Templates for **de** and **fr**\n- Falls back to English when there is no template',
          reviewers: { nodes: [{ name: 'Max Stone' }, { name: 'Demo User' }] },
        }),
      },
      {
        say: 'List the merge requests of this week',
        name: 'mcp__gitlab__list_merge_requests',
        input: { path: 'acme/shop' },
        answer: {
          mergeRequests: {
            nodes: [
              request(41, 'Draft: DEV-12: [cart] keep the discount code over a reload', 'Demo User', 'FAILED', { draft: true }),
              request(40, 'DEV-18: rate limit on the public search', 'Max Stone', 'RUNNING'),
              request(38, 'DEV-15: send the receipt in the language of the order', 'Ann Lee', 'SUCCESS'),
              request(37, 'DEV-17: new sizes in the product filter', 'Ann Lee', 'SUCCESS', { conflicts: true }),
              request(35, 'DEV-9: move product images to the new bucket', 'Max Stone', 'SUCCESS', { state: 'merged', mergedAt: ago(20) }),
            ],
          },
        },
      },
    ],
  },
  {
    id: 'gmail', label: 'Gmail', icon: 'mail', color: '#d9564a',
    text: 'Who wrote, about what and when. Unread conversations are bold, and a subject opens the letter.',
    examples: [
      {
        say: 'Anything important in my mail today?',
        name: 'mcp__claude_ai_Gmail__search_threads',
        input: { query: 'in:inbox newer_than:1d' },
        answer: {
          threads: [
            thread('t1', 3, true, letter('ann@acme.example', 'Release on Thursday', 'Can we still get the receipt fix in? I would like to test it tomorrow morning.', 0.4)),
            thread('t2', 1, true, letter('ci@acme.example', 'Pipeline failed: shop / develop', '2 of 418 tests failed in cart.spec.js.', 3)),
            thread('t3', 6, false, letter('max@acme.example', 'Re: New bucket for the images', 'Copied everything over, the old one stays until Friday.', 7)),
            thread('t4', 1, false, letter('billing@cloud.example', 'Your invoice is ready', 'The invoice for last month can be found in your account.', 21)),
          ],
        },
      },
      {
        say: 'Open the one from Ann',
        name: 'mcp__claude_ai_Gmail__get_message',
        input: { messageId: 'm1' },
        answer: letter('ann@acme.example', 'Release on Thursday', '', 0.4, {
          viewUrl: 'https://mail.google.com/mail/#all/t1',
          plaintextBody: 'Hi,\n\ncan we still get the receipt fix in? I would like to test it tomorrow morning, so that there is a day left if something is wrong.\n\nThe texts for French are in the folder.\n\nAnn',
        }),
      },
    ],
  },
  {
    id: 'slack', label: 'Slack', icon: 'hash', color: '#b0549f',
    text: 'Messages with their author, channel and time. One that was sent is shown as it went out.',
    examples: [
      {
        say: 'What did the team say about the release?',
        name: 'mcp__claude_ai_Slack__slack_search_public',
        input: { query: 'release thursday' },
        answer: {
          messages: {
            matches: [
              said('Ann Lee', 'shop', 'Release moves to *Thursday*, the receipt fix goes in with it', 1),
              said('Max Stone', 'shop', 'Fine by me. <@U1|ann> can you update the notes?', 0.8),
              said('Demo User', 'dev', 'Freeze starts on Wednesday at 18:00', 0.3),
            ],
          },
        },
      },
      {
        say: 'Tell them the fix is ready for testing',
        name: 'mcp__claude_ai_Slack__slack_send_message',
        input: { channel_id: '#shop', message: 'The receipt fix is on staging and ready for testing.' },
        answer: { message_link: 'https://acme.slack.com/archives/C1/p1' },
      },
    ],
  },
  {
    id: 'calendar', label: 'Google Calendar', icon: 'calendar-days', color: '#4a86e8',
    text: 'Events by day, with your own answer and the link to the call.',
    examples: [
      {
        say: 'What is on my calendar until tomorrow?',
        name: 'mcp__claude_ai_Google_Calendar__list_events',
        input: { timeMin: new Date(now).toLocaleDateString('sv') },
        answer: {
          events: [
            meeting('e1', 'Stand-up', at(0, '10:00'), at(0, '10:15'), 'accepted', { hangoutLink: 'https://meet.google.com/abc-defg-hij' }),
            meeting('e2', 'Release planning', at(0, '14:00'), at(0, '15:00'), 'needsAction', { location: 'Room 2' }),
            meeting('e3', 'Design review', at(0, '16:00'), at(0, '16:30'), 'accepted', { status: 'cancelled' }),
            meeting('e4', 'Stand-up', at(1, '10:00'), at(1, '10:15'), 'accepted', { hangoutLink: 'https://meet.google.com/abc-defg-hij' }),
            meeting('e5', 'Lunch with the team', at(1, '12:30'), at(1, '13:30'), 'tentative', { location: 'Canteen' }),
          ],
        },
      },
      {
        say: 'Tell me more about the planning',
        name: 'mcp__claude_ai_Google_Calendar__get_event',
        input: { eventId: 'e2' },
        answer: meeting('e2', 'Release planning', at(0, '14:00'), at(0, '15:00'), 'needsAction', {
          location: 'Room 2', organizer: { displayName: 'Ann Lee' }, hangoutLink: 'https://meet.google.com/klm-nopq-rst',
          description: 'What goes into Thursday and who tests it.<br>Please look through the open merge requests before.',
        }),
      },
    ],
  },
  {
    id: 'buddy', label: 'Buddy', icon: 'bot', color: '#a78bfa',
    text: 'The app\'s own assistant. What it found is a table, a row a session or a project, and a click opens it. What it did is one line. The header opens to the call and the answer as it came.',
    examples: [
      {
        say: 'Where did we work on the discount code?',
        name: 'mcp__wooton__search_sessions',
        input: { terms: ['discount', 'coupon'] },
        answer: [
          `${line(1, 'Keep the discount code after a reload', 'shop · 27m ago · idle · 214 msgs · matched: discount')}\n  … the discount is read once, before the cart has been restored`,
          `${line(2, 'Checkout totals', 'api · 2d ago · running · 58 msgs · matched: discount, coupon')}\n  … a coupon and a discount cannot be used together, so the endpoint`,
          `${line(3, 'Winter sale post', 'blog · 6d ago · idle · 12 msgs · archived · matched: coupon')}\n  … add the coupon to the last paragraph`,
        ].join('\n'),
      },
      {
        say: 'What was done in shop?',
        name: 'mcp__wooton__list_sessions',
        input: { projectPath: SHOP, limit: 50 },
        answer: [
          line(1, 'Keep the discount code after a reload', 'shop · just now · running · 214 msgs · account "Work"'),
          line(4, 'Release on Thursday', 'shop · 12m ago · requires_action · 31 msgs · account "Work"'),
          line(5, 'Can you look at why the pictures on the product page load so slowly on a phone?', 'shop · 3h ago · idle · 1418 msgs · account "Personal"'),
          line(6, 'Receipt language', 'shop · 4h ago · idle · 27 msgs · archived · account "Work"'),
          ...['Flaky cart test', 'Rename the buckets', 'Search rate limit', 'Update the packages', 'Dark theme colours', 'Address form'].map((title, i) =>
            line(7 + i, title, `shop · ${i + 2}d ago · idle · ${(i + 3) * 7} msgs · archived · account "Work"`)),
        ].join('\n'),
      },
      {
        say: 'And in every tree of it?',
        calls: [
          { name: 'mcp__wooton__list_sessions', input: { projectPath: SHOP, limit: 50 }, answer: [
            line(1, 'Keep the discount code after a reload', 'shop · 5m ago · running · 214 msgs'),
            line(6, 'Receipt language', 'shop · 4h ago · idle · 27 msgs · archived'),
          ].join('\n') },
          { name: 'mcp__wooton__list_sessions', input: { projectPath: `${SHOP}-release`, limit: 50 }, answer: 'No sessions match.' },
          { name: 'mcp__wooton__list_sessions', input: { projectPath: BLOG, limit: 50 }, answer: line(3, 'Winter sale post', 'blog · 6d ago · idle · 12 msgs') },
        ],
      },
      {
        say: 'Which trees does shop have?',
        name: 'mcp__wooton__list_worktrees',
        input: { projectPath: SHOP },
        answer: [
          `@project:${SHOP} — main · branch main`,
          `@project:${SHOP}-discount — linked · branch bugfix/DEV-12-discount-code · label "DEV-12 Discount code"`,
          `  ${line(1, 'Keep the discount code after a reload', 'shop-discount · 5m ago · running · 214 msgs')}`,
          `@project:${SHOP}-release — linked · branch release/14 · label "Release on Thursday"`,
        ].join('\n'),
      },
      {
        say: 'What have I not pushed yet?',
        name: 'mcp__wooton__unpushed_work',
        input: {},
        answer: `@project:${SHOP} — shop · branch bugfix/DEV-12-discount-code · 4 changed · 3 unpushed\n@project:${API} — api · branch main · 1 unpushed`,
      },
      {
        say: 'What is everything doing?',
        name: 'mcp__wooton__peek_active_sessions',
        input: {},
        answer: [
          `${line(1, 'Keep the discount code after a reload', 'shop · running')}\n  user · 6m ago: Fix it and run the tests\n  assistant · 1m ago: The code is kept now. Running the cart tests.`,
          `${line(4, 'Checkout totals', 'api · requires_action')}\n  assistant · 3m ago: May I run the migration on the test database?`,
        ].join('\n\n'),
      },
      {
        say: 'Start a session for the receipts and call this tree after it',
        name: 'mcp__wooton__create_session',
        input: { projectPath: SHOP, name: 'Receipt language', prompt: 'Send the receipt in the language of the order, not of the profile.' },
        answer: `Started @session:66666666-0000-4000-8000-000000000000 in @project:${SHOP} with your prompt.`,
      },
      {
        say: 'The receipts need the api too. Go on with both',
        name: 'mcp__wooton__move_session_to_group',
        input: { projects: [SHOP, API], name: 'Receipts, shop and api', prompt: 'Add the language to the order endpoint, then use it in the receipt.' },
        answer: `@session:66666666-0000-4000-8000-000000000000 continues as @session:77777777-0000-4000-8000-000000000000 over 2 projects (group group-2):\n  @project:${SHOP}\n  @project:${API}\nThe new session has already begun. Do no more work here: say where it went in one line and end your turn.`,
      },
      {
        say: 'Which groups do I have?',
        name: 'mcp__wooton__list_groups',
        input: {},
        answer: `group group-1 — "Winter sale" · 2 projects · created 6d ago · /Users/demo/groups/group-1\n  @project:${SHOP}\n  @project:${BLOG}\n\ngroup group-2 — "Receipts, shop and api" · 2 projects · created just now · /Users/demo/groups/group-2\n  @project:${SHOP}\n  @project:${API}`,
      },
      {
        say: 'Now the label',
        name: 'mcp__wooton__set_worktree_alias',
        input: { path: SHOP, alias: 'DEV-15 Receipt language' },
        answer: `@project:${SHOP} is labelled "DEV-15 Receipt language".`,
      },
    ],
  },
  {
    id: 'buddy-work', label: 'Buddy: git, TODO, files', icon: 'bot', color: '#a78bfa',
    text: 'The same table for whatever else it looks at: links of a worktree, changed files, notes and what is due, limits, containers and messages.',
    examples: [
      {
        say: 'Attach this request to the tree',
        name: 'mcp__wooton__link_work',
        input: { add: ['https://git.x.example/acme/shop/-/merge_requests/42'] },
        answer: `@project:${SHOP} — branch bugfix/DEV-12-discount-code · label "Discount code"\ntask DEV-12 https://acme.atlassian.net/browse/DEV-12\nmerge request !42 https://git.x.example/acme/shop/-/merge_requests/42\nlink https://docs.x.example/checkout/discounts`,
      },
      {
        say: 'What links does the api have?',
        name: 'mcp__wooton__work_context',
        input: { path: API },
        answer: `@project:${API} — branch main\nmerge request #7 https://github.com/acme/api/pull/7\nno task known`,
      },
      {
        say: 'Which requests are still open?',
        name: 'mcp__wooton__list_links',
        input: { unfinished: true },
        answer: `@project:${SHOP} — branch bugfix/DEV-12-discount-code · label "Discount code"\ntask DEV-12 https://acme.atlassian.net/browse/DEV-12 — In Progress, seen 5m ago\nmerge request !42 https://git.x.example/acme/shop/-/merge_requests/42 — Open, seen 5m ago\n\n@project:${API} — branch main\nmerge request #7 https://github.com/acme/api/pull/7 — Draft, seen 1h ago`,
      },
      {
        say: 'What is changed in shop?',
        name: 'mcp__wooton__git_status',
        input: { projectPath: SHOP },
        answer: `@project:${SHOP} — branch bugfix/DEV-12-discount-code · 4 changed · 2 unpushed · ahead 2 / behind 0\n  M src/cart/discount.js\n  M src/cart/cart.js\n  ?? test/discount.test.js\n  D src/cart/coupon-old.js`,
      },
      {
        say: 'What should I do first?',
        name: 'mcp__wooton__todo_agenda',
        input: {},
        answer: `Today is ${day(0)} (Tuesday). 4 open · 1 overdue · 1 due today.\n\nOverdue:\n  release.md#1 — Write the release notes · due ${day(-2)} (2d overdue) ⚠️ · in "Release" · @project:${SHOP}\n\nDue today:\n  chores.md#0 — Call the bank back · due ${day(0)} (today) · in "Chores"\n\nNo date:\n  release.md#2 — Thank the testers · in "Release" · @project:${SHOP}\n  chores.md#3 — Sort the old pictures · in "Chores"`,
      },
      {
        say: 'Show my lists',
        name: 'mcp__wooton__list_todos',
        input: {},
        answer: `Today is ${day(0)} (Tuesday).\n\nrelease.md — "Release" · 1/3 done · list due ${day(3)} (in 3d) · edited 2h ago · @project:${SHOP}\n  [x] 0 Tag the version\n  [ ] 1 Write the release notes · due ${day(-2)} (2d overdue) ⚠️\n  [ ] 2 Thank the testers\n\nchores.md — "Chores" · 0/2 done · edited 3d ago\n  [ ] 0 Call the bank back · due ${day(0)} (today)\n  [ ] 1 Sort the old pictures`,
      },
      {
        say: 'Remind me to renew the certificate',
        name: 'mcp__wooton__create_todo',
        input: { title: 'Renew the certificate', due: day(6), projects: [API] },
        answer: `Created note renew-the-certificate.md — "Renew the certificate" · due ${day(6)} (in 6d) · @project:${API}`,
      },
      {
        say: 'How much is left this week?',
        name: 'mcp__wooton__account_limits',
        input: {},
        answer: '5-hour: 38% used · resets in 2h\n7-day: 81% used · resets in 3d\n(as of 4m ago)',
      },
      {
        say: 'What is running in Docker?',
        name: 'mcp__wooton__list_containers',
        input: { all: true },
        answer: `2 running · 1 stopped · CPU 14% · RAM 1.2 GB of 7.7 GB\nshop-web-1 — web · node:22 · Up 3 hours · CPU 12% · RAM 310 MB (4%) · 0.0.0.0:8080->80/tcp · @project:${SHOP}\nshop-db-1 — db · postgres:16 · Up 3 hours · CPU 2% · RAM 890 MB (11%) · @project:${SHOP}\nold-cache — redis:7 · Exited (0) 2 weeks ago`,
      },
      {
        say: 'What is in shop?',
        name: 'mcp__wooton__list_project_files',
        input: { projectPath: SHOP },
        answer: `@project:${SHOP} (root) — 5 entries\nsrc/\ntest/\nCLAUDE.md  2 KB\npackage.json  1 KB\nREADME.md  6 KB`,
      },
      {
        say: 'What does its README say?',
        name: 'mcp__wooton__read_project_file',
        input: { projectPath: SHOP, path: 'README.md' },
        answer: `@project:${SHOP} README.md — 19 lines\n\n# Shop\n\nThe web shop of Acme.\n\n## Run it\n\nnpm install\nnpm start\n\n## Test it\n\nnpm test\n\n## Where things are\n\nsrc/cart: the cart\nsrc/checkout: paying\nsrc/mail: receipts\ntest: all of the tests`,
      },
      {
        say: 'Where did the discount session stop?',
        name: 'mcp__wooton__read_session',
        input: { sessionId: '11111111-0000-4000-8000-000000000000', limit: 2 },
        answer: '@session:11111111-0000-4000-8000-000000000000 — last 2 message(s), oldest first:\nuser · 12m ago: Keep the code after a reload, and add a test for two tabs.\nassistant · 4m ago: The code is saved with the cart now. The test for two tabs fails: the second tab still reads the old cart. I am looking at when it is loaded.',
      },
      {
        say: 'Make a tree for the receipts',
        name: 'mcp__wooton__create_worktree',
        input: { projectPath: SHOP, branch: 'feature/DEV-15-receipts', alias: 'DEV-15 Receipts' },
        answer: `Created @project:${SHOP}-receipts on branch feature/DEV-15-receipts, labelled "DEV-15 Receipts".`,
      },
    ],
  },
  ...MORE_SERVICES,
  {
    id: 'others', label: 'Everything else', icon: 'plug', color: '#8b8680',
    text: 'Services the app knows get a card that says what was done, one that failed says why, and any other server gets a readable row.',
    examples: [
      {
        say: 'Write the release notes into a document',
        name: 'mcp__claude_ai_Google_Docs__create_document',
        input: { title: 'Release notes for Thursday' },
        answer: 'Created.',
      },
      {
        say: 'Which errors came in overnight?',
        name: 'mcp__sentry__search_issues',
        input: { query: 'is:unresolved age:-12h' },
        answer: 'The token has expired. Connect the server again.',
        isError: true,
      },
      {
        say: 'Deploy it to staging',
        name: 'mcp__plugin_team_deploys__start_deploy',
        input: { name: 'staging' },
        answer: 'Deploy started.',
      },
    ],
  },
];

/** An example's calls: most have one, and are it. */
export const callsOf = example => example.calls || [example];

/** One example as the records a transcript would hold. A call without an answer still runs. */
export function recordsOf(example, id) {
  const records = [{ type: 'user', message: { content: [{ type: 'text', text: example.say }] } }];
  callsOf(example).forEach(({ name, input, answer, content: blocks, isError = false }, i) => {
    const callId = i ? `${id}-${i}` : id;
    records.push({ type: 'assistant', timestamp: new Date(now).toISOString(), message: { content: [{ type: 'tool_use', id: callId, name, input }] } });
    if (answer === undefined) return;
    const content = blocks || (typeof answer === 'string' ? answer : JSON.stringify(answer));
    records.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: callId, content, is_error: isError }] } });
  });
  return records;
}
