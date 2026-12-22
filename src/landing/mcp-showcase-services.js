// More of the "Styled MCP responses" tab: services whose answers
// src/vue/service-answers.js reads. In the shape the servers send, all invented.

const now = Date.now();
const MINUTE = 60e3;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ago = ms => new Date(now - ms).toISOString();
const day = days => new Date(now + days * DAY).toLocaleDateString('sv');

/** A screen drawn here, so no picture of anybody's has to be shipped. */
const screen = body => ({
  type: 'image',
  source: {
    type: 'base64', media_type: 'image/svg+xml',
    data: btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 480 270" font-family="sans-serif">${body}</svg>`),
  },
});
const CART = '<rect width="480" height="270" fill="#f6f7f9"/><rect width="480" height="38" fill="#fff"/>'
  + '<circle cx="24" cy="19" r="8" fill="#5b7cfa"/><rect x="40" y="14" width="60" height="10" rx="5" fill="#cfd5e1"/>'
  + '<rect x="24" y="58" width="270" height="56" rx="8" fill="#fff"/><rect x="24" y="124" width="270" height="56" rx="8" fill="#fff"/>'
  + '<rect x="36" y="68" width="36" height="36" rx="6" fill="#ffd9b8"/><rect x="36" y="134" width="36" height="36" rx="6" fill="#c9e7d6"/>'
  + '<rect x="84" y="74" width="110" height="9" rx="4" fill="#9aa4b8"/><rect x="84" y="140" width="90" height="9" rx="4" fill="#9aa4b8"/>'
  + '<rect x="312" y="58" width="144" height="122" rx="8" fill="#fff"/><text x="326" y="84" font-size="13" fill="#4a5468">Total</text>'
  + '<text x="326" y="110" font-size="20" font-weight="700" fill="#1d2433">EUR 48.00</text>'
  + '<rect x="326" y="132" width="116" height="32" rx="8" fill="#5b7cfa"/><text x="384" y="153" font-size="13" fill="#fff" text-anchor="middle">Check out</text>';

// ── Kibana ────────────────────────────────────────────────────────

const START = now - HOUR;
const RANGE = { from: new Date(START).toISOString(), to: new Date(now).toISOString() };
const LOGS_QUERY = 'FROM logs-* | WHERE service.name IN ("checkout", "payments") | SORT @timestamp DESC | LIMIT 100';
const SAID = [
  ['error', 'checkout', 'Payment provider did not answer in 5000 ms'],
  ['error', 'checkout', 'POST /orders 502 order=1042 retry=3'],
  ['warn', 'payments', 'Connection pool is exhausted: 50 of 50 in use, 118 waiting'],
  ['error', 'checkout', 'Payment provider did not answer in 5000 ms'],
  ['info', 'payments', 'Switched to the second provider'],
];
/** Lines a minute, newest first: a burst in the middle of the hour. */
const BURST = [1, 1, 1, 2, 3, 4, 6, 11, 14, 9, 4, 2, 1, 1, 2, 1, 1, 1, 1, 1];
const LINES = BURST.flatMap((count, slice) => Array.from({ length: count }, (_, i) => {
  const at = now - 1000 - (slice + i / count) * 3 * MINUTE + 137;
  return [new Date(at).toISOString(), ...SAID[(slice + i) % SAID.length]];
}));

// ── Grafana ───────────────────────────────────────────────────────

const LATENCY = [0.3, 0.31, 0.3, 0.32, 0.35, 0.6, 1.9, 4.2, 4.8, 4.1, 2.6, 1.2, 0.6, 0.4, 0.36, 0.34];
const at = (i, all) => now - HOUR + (i / (all - 1)) * HOUR;

// ── Vercel ────────────────────────────────────────────────────────

const deploy = (message, branch, state, target, ms) => ({
  id: `dpl_${branch.length}`, name: 'shop', url: 'shop-demo.example.com', state, target, created: now - ms,
  meta: { githubCommitMessage: message, githubCommitRef: branch },
});

const task = (name, due, project, completed = false) => ({
  gid: String(name.length), name, completed, due_on: due, projects: [{ name: project }], permalink_url: 'https://app.asana.com/0/1/2',
});
const file = (title, mimeType, ownerName, ms) => ({ id: title, title, mimeType, ownerName, modifiedTime: ago(ms), viewUrl: 'https://drive.google.com/file/d/f1/view' });
const commitPage = path => `https://github.com/acme/shop/${path}`;

export const MORE_SERVICES = [
  {
    id: 'kibana', label: 'Kibana and Elasticsearch', icon: 'search', color: '#1f9fb0',
    text: 'Log lines with their time, level and service, under a strip that shows when they came. An ES|QL answer is a table, one record is its message and fields. “Open in Discover” shows the same there.',
    examples: [
      {
        say: 'What went wrong in checkout during the last hour?',
        name: 'mcp__kibana__platform_core_search',
        input: { query: 'logs of checkout and payments, last hour', index: 'logs-*' },
        answer: {
          results: [
            { type: 'query', data: { esql: LOGS_QUERY } },
            {
              type: 'esql_results',
              data: {
                query: LOGS_QUERY, time_range: RANGE, values: LINES,
                columns: ['@timestamp', 'log.level', 'service.name', 'message'].map(name => ({ name, type: 'keyword' })),
              },
            },
          ],
        },
      },
      {
        say: 'Open the first one',
        name: 'mcp__kibana__platform_core_get_document_by_id',
        input: { id: 'a1', index: 'logs-shop' },
        answer: {
          results: [{
            type: 'resource',
            data: {
              reference: { id: 'a1', index: 'logs-shop' },
              content: {
                '@timestamp': LINES[0][0], message: 'Payment provider did not answer in 5000 ms', log: { level: 'error' },
                service: { name: 'checkout' }, host: { name: 'web-2' }, trace: { id: '7f3a' },
                error: { stack_trace: 'TimeoutError: no answer in 5000 ms\n    at PaymentClient.charge (src/payments/client.js:88)\n    at placeOrder (src/orders/place.js:41)' },
              },
            },
          }],
        },
      },
      {
        say: 'Which services fail the most?',
        name: 'mcp__kibana__platform_core_execute_esql',
        input: { query: 'FROM logs-* | WHERE log.level == "error" | STATS errors = COUNT(*), hosts = COUNT_DISTINCT(host.name) BY service.name | SORT errors DESC' },
        answer: {
          results: [{
            type: 'esql_results',
            data: {
              columns: [{ name: 'service.name', type: 'keyword' }, { name: 'errors', type: 'long' }, { name: 'hosts', type: 'long' }],
              values: [['checkout', 1904, 3], ['payments', 311, 2], ['search-api', 48, 4], ['mailer', 7, 1]],
            },
          }],
        },
      },
    ],
  },
  {
    id: 'grafana', label: 'Grafana, Prometheus and Loki', icon: 'chart-no-axes-column', color: '#d98324',
    text: 'A metric as a line, Loki logs in the same shape as Kibana\'s, and alerts with the ones that fire on top.',
    examples: [
      {
        say: 'How is the latency of checkout?',
        name: 'mcp__grafana__query_prometheus',
        input: { expr: 'histogram_quantile(0.95, sum by (le) (rate(http_duration_seconds_bucket{app="checkout"}[5m])))' },
        answer: {
          data: [{ metric: { app: 'checkout' }, values: LATENCY.map((v, i) => [at(i, LATENCY.length) / 1000, String(v)]) }],
          exploreUrl: 'https://grafana.example.com/explore',
        },
      },
      {
        say: 'And what do its logs say?',
        name: 'mcp__grafana__query_loki_logs',
        input: { logql: '{app="checkout"} |= "error"' },
        answer: {
          data: LINES.slice(20, 50).map(([time], i) => ({
            timestamp: `${Date.parse(time)}000000`, labels: { app: 'checkout', detected_level: 'error' },
            line: i % 3 === 2 ? `order not saved: payment is unknown order=${1037 - i}` : `payment provider timeout order=${1042 - i}`,
          })),
        },
      },
      {
        say: 'Is anything still firing?',
        name: 'mcp__grafana__alerting_manage_rules',
        input: { operation: 'list' },
        answer: {
          rules: [
            { title: 'Search does not answer', state: 'inactive', rule_group: 'search-api' },
            { title: 'Checkout is slow', state: 'pending', annotations: { summary: 'p95 over 1 s' } },
            { title: 'Queue of receipts is growing', state: 'firing', rule_group: 'mailer' },
          ],
          truncated: false,
        },
      },
    ],
  },
  {
    id: 'github', label: 'GitHub', icon: 'git-pull-request', color: '#8a7bd8',
    text: 'A pull request with what holds it back, its branches and its size, and issues with their labels.',
    examples: [
      {
        say: 'Is my pull request ready?',
        name: 'mcp__github__pull_request_read',
        input: { method: 'get', owner: 'acme', repo: 'shop', pullNumber: 52 },
        answer: {
          number: 52, title: 'Keep the discount code over a reload', state: 'open', draft: false, merged: false, mergeable_state: 'unstable',
          html_url: commitPage('pull/52'), user: { login: 'demo' }, requested_reviewers: ['ann'],
          additions: 124, deletions: 38, changed_files: 6, head: { ref: 'fix/discount-code' }, base: { ref: 'main' },
          body: 'The code is kept with the cart instead of the page.\n\nCloses #47',
        },
      },
      {
        say: 'Which issues are open for the release?',
        name: 'mcp__github__list_issues',
        input: { owner: 'acme', repo: 'shop' },
        answer: {
          issues: [
            { number: 47, title: 'Discount code is lost after a reload', state: 'OPEN', user: { login: 'demo' }, labels: ['bug'], assignees: [], html_url: commitPage('issues/47'), updated_at: ago(2 * DAY) },
            { number: 45, title: 'Receipt in the language of the order', state: 'OPEN', user: { login: 'ann' }, labels: ['feature'], assignees: [], html_url: commitPage('issues/45'), updated_at: ago(4 * DAY) },
            { number: 41, title: 'Describe how to set up the shop locally', state: 'OPEN', user: { login: 'max' }, labels: ['docs'], assignees: [], html_url: commitPage('issues/41'), updated_at: ago(8 * DAY) },
          ],
          totalCount: 3,
        },
      },
    ],
  },
  {
    id: 'jetbrains', label: 'JetBrains IDEs', icon: 'code', color: '#c7559a',
    text: 'GoLand, PhpStorm, WebStorm and the rest: problems by line, search hits, and how a run ended.',
    examples: [
      {
        say: 'Does the IDE see problems in the cart?',
        name: 'mcp__goland__get_file_problems',
        input: { filePath: 'internal/cart/discount.go', errorsOnly: false },
        answer: {
          filePath: 'internal/cart/discount.go',
          errors: [
            { severity: 'ERROR', line: 18, column: 9, description: "Unresolved reference 'Total'", lineContent: 'sum := cart.Total()' },
            { severity: 'WARNING', line: 31, column: 2, description: 'Unhandled error', lineContent: 'store.Save(code)' },
            { severity: 'WARNING', line: 44, column: 12, description: "Unused parameter 'ctx'", lineContent: 'func clear(ctx context.Context)' },
          ],
        },
      },
      {
        say: 'Run the cart tests',
        name: 'mcp__phpstorm__execute_run_configuration',
        input: { configurationName: 'Cart tests' },
        answer: { exitCode: 1, output: 'CartTest::testDiscountSurvivesReload\nFailed asserting that 60.0 matches expected 48.0.\ntests/CartTest.php:57\n\nFAILURES!\nTests: 42, Assertions: 118, Failures: 1.' },
      },
    ],
  },
  {
    id: 'confluence', label: 'Confluence', icon: 'book-open', color: '#3f7fe0',
    text: 'The page: its space, who changed it last and how it starts. A search is a list of pages.',
    examples: [
      {
        say: 'How do we make a release?',
        name: 'mcp__atlassian__confluence_get_page',
        input: { page_id: '1201' },
        answer: {
          metadata: {
            id: '1201', title: 'How we release', url: 'https://acme.atlassian.net/wiki/spaces/DEV/pages/1201', space: { key: 'DEV', name: 'Development' },
            version: 14, version_author: 'Ann Lee', updated: ago(3 * DAY),
            content: { value: 'The branch is frozen on Wednesday at 18:00.\n\n- Check that the pipeline is green\n- Write the notes from the merged requests\n- Release on Thursday before noon' },
          },
        },
      },
      {
        say: 'What else is written about it?',
        name: 'mcp__claude_ai_Atlassian__searchConfluenceUsingCql',
        input: { cloudId: 'acme.atlassian.net', cql: 'text ~ "release"' },
        answer: {
          results: [
            { title: 'How we @@@hl@@@release@@@endhl@@@', excerpt: 'The branch is frozen on Wednesday', resultGlobalContainer: { title: 'Development' }, lastModified: ago(3 * DAY) },
            { title: 'Rolling back', excerpt: 'When and how to take a release back', resultGlobalContainer: { title: 'Development' }, lastModified: ago(60 * DAY) },
            { title: 'Release calendar', excerpt: 'Dates for the next quarter', resultGlobalContainer: { title: 'Product' }, lastModified: ago(7 * DAY) },
          ],
        },
      },
    ],
  },
  {
    id: 'google', label: 'Google Drive and Sheets', icon: 'folder', color: '#2f9e68',
    text: 'Files with their kind, owner and last change. Cells are a table.',
    examples: [
      {
        say: 'Find the texts for the receipt',
        name: 'mcp__claude_ai_Google_Drive__search_files',
        input: { query: "title contains 'receipt'" },
        answer: {
          files: [
            file('Receipt texts', 'application/vnd.google-apps.document', 'Ann Lee', HOUR),
            file('Receipts by country', 'application/vnd.google-apps.spreadsheet', 'Max Stone', DAY),
            file('receipt-layout.pdf', 'application/pdf', 'Ann Lee', 14 * DAY),
          ],
        },
      },
      {
        say: 'Show the numbers by country',
        name: 'mcp__claude_ai_Google_Sheets__get_values',
        input: { spreadsheetId: 'Receipts by country', range: 'A1:D5' },
        answer: {
          range: 'A1:D5', majorDimension: 'ROWS',
          values: [['Country', 'Orders', 'Receipts', 'Language'], ['Germany', '1,840', '1,832', 'de'], ['France', '1,214', '1,190', 'fr'], ['Austria', '402', '402', 'de'], ['Ireland', '96', '95', 'en']],
        },
      },
    ],
  },
  {
    id: 'notion', label: 'Notion', icon: 'notebook-pen', color: '#8b8680',
    text: 'A page with its properties and first lines. A search is a list of pages.',
    examples: [
      {
        say: 'Open the plan for the spring sale',
        name: 'mcp__claude_ai_Notion__notion-fetch',
        input: { id: 'Spring sale' },
        answer: {
          metadata: { type: 'page' }, title: 'Spring sale', url: 'https://www.notion.so/p1',
          text: '<page url="https://www.notion.so/p1">\n<properties>\n{"Name":"Spring sale","Status":"In progress","Team":"Shop","date:Due:start":"2 March"}\n</properties>\n<content>\nStarts on Monday with the newsletter.\n- Banner on the first page\n- Codes for returning customers\n- Extra stock for the ten best sellers\n</content>\n</page>',
        },
      },
      {
        say: 'Any notes from the last meetings?',
        name: 'mcp__claude_ai_Notion__notion-search',
        input: { query: 'meeting notes' },
        answer: {
          results: [
            { title: 'Shop weekly', type: 'page', url: 'https://www.notion.so/p2', highlight: 'Receipt fix goes out on Thursday', timestamp: ago(DAY) },
            { title: 'Design review', type: 'page', url: 'https://www.notion.so/p3', highlight: 'New filter for sizes', timestamp: ago(3 * DAY) },
          ],
        },
      },
    ],
  },
  {
    id: 'figma', label: 'Figma', icon: 'pen-tool', color: '#d9694f',
    text: 'The frame itself, so it is clear what Claude is looking at.',
    examples: [
      { say: 'Build the cart as in the design', name: 'mcp__claude_ai_Figma__get_screenshot', input: { name: 'Cart / Desktop' }, answer: '', content: [screen(CART)] },
    ],
  },
  {
    id: 'tasks', label: 'Linear and Asana', icon: 'circle-dot', color: '#6b74d6',
    text: 'Tasks in the shape of a Jira issue, with the priority and the date they are due.',
    examples: [
      {
        say: 'What is ENG-7?',
        name: 'mcp__linear__get_issue',
        input: { id: 'ENG-7' },
        answer: {
          id: 'ENG-7', title: 'Search takes three seconds on a cold cache', status: 'In Progress', priority: { value: 2, name: 'High' },
          assignee: 'Max Stone', project: 'Search', dueDate: day(12), url: 'https://linear.app/acme/issue/ENG-7',
          description: 'The first search after a deploy reads the whole index. Warm it up at the start.',
        },
      },
      {
        say: 'And what is on my list in Asana?',
        name: 'mcp__claude_ai_Asana__get_tasks',
        input: { name: 'My tasks' },
        answer: {
          data: [
            task('Proofread the receipt texts', day(-1), 'Spring sale'),
            task('Pick photos for the banner', day(3), 'Spring sale'),
            task('Order test prints', null, 'Shop', true),
          ],
        },
      },
    ],
  },
  {
    id: 'database', label: 'Databases', icon: 'database', color: '#2f9e78',
    text: 'Supabase, Postgres, Neon, BigQuery: the query as it ran and its rows as a table.',
    examples: [
      {
        say: 'How many orders used a code this week?',
        name: 'mcp__supabase__execute_sql',
        input: { query: 'select code, count(*) as orders, sum(total) as total from orders group by code order by orders desc' },
        answer: {
          result: `Below is the result of the SQL query.\n\n<untrusted-data-demo>\n${JSON.stringify([
            ['SPRING', 318, 15264], ['WELCOME', 204, 7140], ['FRIENDS', 57, 2394], ['VIP', 12, 1860],
          ].map(([code, orders, total]) => ({ code, orders, total })))}\n</untrusted-data-demo>\n\nUse this data to answer.`,
        },
      },
    ],
  },
  {
    id: 'browser', label: 'Playwright and Chrome DevTools', icon: 'globe', color: '#4f8fc9',
    text: 'The page that was opened, what it looked like and whether its console complained.',
    examples: [
      {
        say: 'Check the cart in a browser',
        name: 'mcp__playwright__browser_navigate',
        input: { url: 'http://localhost:3000/cart' },
        answer: '### Page\n- Page URL: http://localhost:3000/cart\n- Page Title: Cart\n- Console: 1 errors, 0 warnings',
      },
      { say: 'Show me', name: 'mcp__playwright__browser_take_screenshot', input: {}, answer: '', content: [screen(CART)] },
    ],
  },
  {
    id: 'vercel', label: 'Vercel', icon: 'rocket', color: '#7d8590',
    text: 'Deployments with how they ended, from which branch and where they can be seen.',
    examples: [
      {
        say: 'Did the last deployment go through?',
        name: 'mcp__claude_ai_Vercel__list_deployments',
        input: { name: 'shop' },
        answer: {
          deployments: [
            deploy('Keep the discount code over a reload', 'fix/discount-code', 'ERROR', null, 4 * MINUTE),
            deploy('New sizes in the filter', 'feature/sizes', 'BUILDING', null, 6 * MINUTE),
            deploy('Move product images', 'main', 'READY', 'production', DAY),
          ],
        },
      },
    ],
  },
  {
    id: 'sentry', label: 'Sentry', icon: 'bug', color: '#8365c0',
    text: 'An error with how often it happens, to how many people, and where in the code.',
    examples: [
      {
        say: 'What is breaking the cart?',
        name: 'mcp__claude_ai_Sentry__get_issue_details',
        input: { issueId: 'SHOP-3' },
        answer: {
          issue: {
            shortId: 'SHOP-3', title: 'TypeError: cart.total is not a function', status: 'unresolved', occurrences: 128, usersImpacted: 41,
            firstSeen: ago(2 * DAY), lastSeen: ago(3 * MINUTE), url: 'https://acme.sentry.io/issues/SHOP-3',
          },
          event: {
            exceptions: [{
              stacktrace: {
                frames: [
                  { filename: 'src/app.js', lineNo: 40, function: 'onReload', inApp: true },
                  { filename: 'src/cart/cart.js', lineNo: 92, function: 'recalculate', inApp: true },
                  { filename: 'src/cart/discount.js', lineNo: 18, function: 'applyDiscount', inApp: true },
                ],
              },
            }],
          },
        },
      },
      {
        say: 'Anything else new?',
        name: 'mcp__claude_ai_Sentry__search_issues',
        input: { query: 'is:unresolved age:-24h' },
        answer: {
          issues: [
            { shortId: 'SHOP-3', title: 'TypeError: cart.total is not a function', status: 'unresolved', occurrences: 128, usersImpacted: 41, lastSeen: ago(3 * MINUTE), url: 'https://acme.sentry.io/issues/SHOP-3' },
            { shortId: 'SHOP-5', title: 'Timeout: search did not answer', status: 'unresolved', occurrences: 9, usersImpacted: 7, lastSeen: ago(HOUR), url: 'https://acme.sentry.io/issues/SHOP-5' },
          ],
        },
      },
    ],
  },
  {
    id: 'monitoring', label: 'Datadog and PagerDuty', icon: 'gauge', color: '#8a63c9',
    text: 'What is on fire and who has it, and a metric as a line rather than a list of numbers.',
    examples: [
      {
        say: 'Who is on the incident?',
        name: 'mcp__pagerduty__list_incidents',
        input: { query_model: { status: ['triggered', 'acknowledged'] } },
        answer: {
          response: [
            { incident_number: 31, title: 'Search does not answer', status: 'acknowledged', service: { summary: 'search-api' }, assignments: [{ assignee: { summary: 'Max Stone' } }], created_at: ago(12 * MINUTE) },
            { incident_number: 30, title: 'Queue of receipts is growing', status: 'triggered', service: { summary: 'mailer' }, assignments: [], created_at: ago(20 * MINUTE) },
          ],
        },
      },
      {
        say: 'Is the search getting better?',
        name: 'mcp__datadog__get_datadog_metric',
        input: { query: 'p95:search.latency{env:prod}' },
        answer: {
          series: [{
            metric: 'search.latency', unit: [{ short_name: 'ms' }],
            pointlist: [280, 300, 290, 310, 420, 980, 2100, 2900, 2700, 2450, 1600, 900, 520, 380, 330, 310].map((v, i, all) => [at(i, all.length), v]),
          }],
        },
      },
    ],
  },
  {
    id: 'docs', label: 'Documentation search', icon: 'book-open', color: '#3aa58f',
    text: 'Context7 and the like: which pages the answer is based on, to open and check.',
    examples: [
      {
        say: 'How do I retry a request in our HTTP library?',
        name: 'mcp__context7__query-docs',
        input: { query: 'retry a failed request' },
        answer: '### Retry a failed request\n\nSource: https://docs.example.com/retry\n\n```js\nretry(send, { times: 3 });\n```\n\n--------------------------------\n\n### Timeouts\n\nSource: https://docs.example.com/timeouts\n\nA request waits for ten seconds.\n\n--------------------------------\n\n### Errors and how to handle them\n\nSource: https://docs.example.com/errors\n\n```js\ncatch (err) {}\n```',
      },
    ],
  },
];
