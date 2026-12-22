# CLAUDE.md

Guidance for Claude Code (claude.ai/code) working in this repo.

## Rules

- Never `git commit` or `git push` unless user explicitly asks.
- The repository is public. Nothing from a real session goes into tests, comments
  or docs: no real task numbers or titles, names, addresses, home folders,
  session or connector ids. Use `demo`, `acme`, `x.example`, `DEV-1`.
  `scripts/check-private.js` looks for them before a commit (`.githooks`) and in
  `npm test`; it knows shapes, not names, so it does not replace looking.
- MCP cards are designed on the landing page first: its "Styled MCP responses" tab
  is the source of truth for how they look. A new card, or a new look for one, is
  drafted there on made-up data (`src/landing/mcp-drafts.js`), shown to the user with `npm run build:landing` and
  `npm run preview:landing` (`http://localhost:3000/#mcp`), and built into the app
  only once they approve it; the draft then goes away and the tab draws the app's
  own card. Any other design goes straight into the app, to be tried there.

## Commands

```bash
# Install dependencies (compiles native modules node-pty and better-sqlite3)
npm install

# Start the app (bundles CodeMirror + Vue once, launches Electron)
npm start

# Dev mode: bundles everything, then watches Vue files + hot-reloads on change
npm run dev

# Faster iteration (skips slow CodeMirror bundle, still rebuilds Vue once)
npm run electron

# Rebundle CodeMirror only (needed after editing public/codemirror-setup.js)
npm run bundle:codemirror

# Run tests
npm test

# Run a single test file
node --test test/folder-index-state.test.js

# Build for distribution
npm run build:mac     # DMG + zip (arm64 + x64)
npm run build:win     # NSIS installer
npm run build:linux   # AppImage + deb
```

Tests use Node built-in `node:test` runner. No Jest, no Mocha.

Dependency versions are exact (`.npmrc` has `save-exact=true`); the lockfile
pins the rest. `dependencies` is what the packaged app loads at runtime — main
process `require`s plus the xterm files `public/index.html` loads from
`node_modules`. Anything only bundled (CodeMirror, marked, Vue) or only used by
scripts is a devDependency. Check with `npm audit` after changing either.

## Architecture

WootonPad = **Electron app**. Session manager + IDE emulator for Claude Code CLI. Standard Electron split:

- **Main process** (`main.js`) — all Node.js/filesystem/PTY logic. Talks to renderer over IPC.
- **Renderer process** (`public/`) — plain HTML/CSS/JS, no framework. Gets `window.api` from preload bridge.
- **Preload** (`preload.js`) — context bridge exposing `window.api` to renderer. Every IPC channel declared here.

### Data flow

1. Claude Code stores sessions as `.jsonl` under `~/.claude/projects/<encoded-path>/`.
2. `main.js` watches that dir, keeps **SQLite cache** (`~/.wootonpad/wootonpad.db` via `db.js`) of session metadata + full-text search index. Accounts made before the rename keep their `~/.switchboard/accounts/<id>` folders: Claude Code encodes a session's project path into the folder name it stores the transcript under, so moving one would orphan its sessions.
3. Cache filled by **Worker thread** (`workers/scan-projects.js`) on first load, or incrementally by `session-cache.js` when watcher sees `.jsonl` changes.
4. Renderer calls `window.api.getProjectSets()` → IPC → `buildProjectSets()` for the project/session tree. Returns `{ visible, all }` — archive-filtered and unfiltered — in one pass: sidebar and project page need both, neither derivable from the other in renderer.

### Key modules

| File | Role |
|------|------|
| `db.js` | SQLite schema, migrations, all DB read/write helpers (`~/.wootonpad/wootonpad.db`, renamed from switchboard.db on first open) |
| `session-cache.js` | In-memory + DB cache; incremental folder refresh |
| `session-transitions.js` | Detects fork/plan-accept transitions in active PTY sessions by watching for new `.jsonl` files |
| `mcp-bridge.js` | Per-session WebSocket MCP server — registers WootonPad as VS Code–compatible IDE, so Claude CLI sends diffs/file-opens here, not to a real editor |
| `derive-project-path.js` | Decodes encoded folder names back to filesystem paths |
| `encode-project-path.js` | Encodes filesystem path to `~/.claude/projects/<folder>` convention |
| `shell-profiles.js` | Shell discovery (zsh, bash, WSL) + argv construction for PTY spawn |
| `schedule-runner.js` / `schedule-ipc.js` | Cron-style scheduled tasks |
| `workers/scan-projects.js` | Worker thread for initial full scan of `~/.claude/projects/` |
| `usage-ledger.js` | Usage stats arithmetic: token rows from transcripts, prices as weights, splitting each rise of a plan meter over the replies behind it, per-day/per-project summary. Pure |
| `usage-stats.js` | Usage stats side effects: `workers/usage-scan.js` (incremental transcript read), limit readings (usage API poll + `rate_limit_event`), the queries behind `UsageStats.vue` |
| `session-handover.js` | What an agent may ask about its own session: which one it is (tool call id → session, from the PreToolUse hook), and carrying it on as a group session with its history. Behind `rename_session` and `move_session_to_group` |
| `worktrees.js` | A repository's working trees and their aliases, from git's own files; groups project entries by them |
| `work-links.js` | A branch's task and merge requests: task numbers out of labels and branch names, links saved in git config, noticing a request a session has just opened. Shared by main and the renderer |
| `link-status.js` | How the work behind saved links stands, and what it is called. Read out of what agents get from their own MCP servers and CLIs (PostToolUse hook), so it is as old as the last look, and asked for by the app itself (`link-refresh.js`). Also the order rows stand and move in (`stackRows`, `moveRow`) and which two speak for a tree in the sidebar (`headline`). Kept in the `linkStatuses` setting, shown in `WorkLinks.vue` |
| `src/vue/task-stage.js` | A task's color and glyph by its status's name (work blue, review and testing brown, done green); Jira's category only when the name says nothing. Used by the lists, the panel and the chat's cards |
| `link-refresh.js` | Asking how saved links stand without an agent: `gh`, `glab` (else the GitLab token), and Jira with the token from Settings. A token only goes to the address in Settings, a CLI is only asked about its own site or a remote's host. What is not set up comes back as a problem naming the setting. Behind the panel's Update statuses, `refresh_links` and `list_links` |
| `desktop-archive.js` | Sessions archived in the official Claude desktop app, archived here too. Reads its files, never writes them: one way only |
| `session-groups.js` | Group sessions: `<configDir>/groups/group-N` folders, `wooton-group.json` manifest, generated CLAUDE.md |
| `chat-agent.js` | Chat tab assistant: persistent per-account SDK session in `<configDir>/wooton-chat`, its system prompt |
| `wooton-mcp.js` | In-process MCP server (`mcp__wooton__*`) giving the assistant the app's own tools; formatting only, deps from `main.js` |
| `buddy-mcp.js` | Buddy's tools over local HTTP (`127.0.0.1`, bearer token) for agents outside the app; the switch is under the search on Buddy's tab. Tools and rules come from `wooton-mcp.js` / `tool-policy.js` |
| `git-refresh.js` | When a project's git numbers are re-read: a session's turn ends or stops to ask, and every 10 s while the one on screen works. The read itself is `refreshProjectGit` in `main.js` |
| `external-editors.js` / `editor-launcher.js` | Opening a project's changes in the user's editor. JetBrains runs a script inside the open IDE (`ideScript`) and shows its own git diff; VS Code gets a two-file diff; so does Zed, in the project's window. The pick is per project (`externalEditor` setting), and clicks on changed files follow it |
| `connector-directory.js` / `mcp-login.js` | "Add connector" on the account page: claude.ai's public directory, trimmed and searched, and `claude mcp login` run in a hidden pseudo-terminal (it refuses to work without one). A service only claude.ai can sign in to is opened there instead. Servers are added with `claude mcp add-json --scope user`: the CLI ignores `mcpServers` in settings.json |
| `src/vue/mcp-tools.js` | MCP calls in words: known services (Slack, Gmail, Jira, JetBrains…) get a card like Buddy's, any other server a readable row. A new service is one line in `SERVICES`. A Jira answer is drawn as the issue (`jira-issues.js`): title, status, people, dates, five lines of the description, its links and the last comment, with only the fields the answer carries — except the status, which falls back to the last one seen (`link-statuses.js`). Gmail and Slack answers are drawn as their messages (`message-lists.js`), Google Calendar's as events by day (`calendar-events.js`). Buddy's own lists of sessions and projects are tables (`wootonList` in `wooton-tools.js`; links, git, TODO, limits, files and containers in `wooton-answers.js`; both read the lines `wooton-mcp.js` writes: change them together). Calls of one tool in a row are one card with a row per call (`joinCards` in `message-render.js`). Each has made-up examples on the landing page's "Styled MCP responses" tab (`src/landing/mcp-showcase.js`), drawn by the same renderer; cards still being designed are there too (`mcp-drafts.js`, empty when there are none) |
| `src/vue/service-answers.js` | Every other service's answer as a card: one tolerant reader a service (GitHub and GitLab in `request-answers.js`, Kibana and Grafana in `log-answers.js`, shared parts in `answer-read.js`) gives a `Card` of title, pills, rows, table, log lines or a curve, or null, and then the answer is shown as it came. Drawn by `renderAnswer` in `message-render.js`; examples in `src/landing/mcp-showcase-services.js`. "Open in Discover" needs the query, the time and Kibana's address, which `kibana-servers` takes from the MCP config; without all three there is no link |
| `session-plan.js` | Claude's plan cards in the SDK chat, folded from its task tool calls — shared by main (whole transcript) and the renderer (live). Needs `CLAUDE_CODE_ENABLE_TODO_TOOLS`, set in `sdk-session.js`. The Claude desktop app's plan (`mcp__ccd_turn__*`) is folded into the same cards |
| `session-tasks.js` | What a session runs right now — sub-agents and commands, in front or behind — folded from the SDK stream in `sdk-session.js`. Drawn under the call's row (`paintTasks`) and in Background tasks, with Stop and Move to background. The Stop of a turn leaves them running (`perTaskStopAffordance`) |
| `subagent-mcp.js` | Holds a sub-agent back while the session's MCP servers are still connecting (SubagentStart hook, first 35 s only) and tells it how each stands; otherwise it reports "no access to Jira". SDK sessions only |
| `RewindDialog.vue` | Files put back to before a message (`rewindSdkFiles`: only what Claude edited, never what a command did) |
| `project-instructions.js` | A project's CLAUDE.md and CLAUDE.local.md — the second only for this machine, kept out of git through `.git/info/exclude`. In the side panel's Working tree pane |
| `src/vue/agent-message.js` | User turns nobody typed: a sub-agent's report, a background task's end, a skill's instructions, and prompts queued mid-turn. Drawn by `renderAgentMessage` in `message-render.js` |
| `turn-changes.js` | The "Changed N files" card under a chat answer: which turns earn one (a finished plan, or 3+ files and 150+ lines) and what they changed, from the transcript's own edit results — not git. Read by `transcript-window.js`, drawn by `ChangesCard.vue` |
| `src/vue/edit-diff.js` | The diff behind an Edit or Write row and its +N −N: from the answer's `structuredPatch` (real line numbers), or from the call's own texts until it lands. Drawn by `makeDiff` in `message-render.js`, which also puts lines and size on a Read row |
| `todo-due.js` | Due dates on TODO notes: parsing, status, labels, Buddy's agenda — shared by main and the renderer |
| `session-alerts.js` | When a session is worth a system notification (waiting on you; finished a turn longer than the threshold) |
| `tray-status.js` | Menu-bar status light (macOS): state from session statuses, icons drawn as bitmaps |
| `dev-reload.js` | Running from source only: relaunch on a main-process edit, reload the window on a rebuilt bundle |
| `project-files.js` | The assistant's only file access: one directory listing or one file (≤64 KB) inside a known project or group; refuses `..`, symlinks, secrets, binaries |
| `public/app.js` | Renderer entry; top-level state, routing between sidebar views |
| `public/accent.js` | The accent color (`accentColor`, Settings → Interface): sets `--accent-base`, from which the CSS makes `--accent` and `--accent-soft`. Interactive things use those; `--orange-*` is only for "waiting on you" and warnings |
| `public/sidebar.js` | Left sidebar: project/session list, search, starred/archived filters |
| `public/terminal-manager.js` | xterm.js instances, PTY attach/detach, grid view |
| `public/viewer-panel.js` | Right panel: file viewer + diff review UI (CodeMirror) |
| `public/codemirror-setup.js` | CodeMirror bundle entry (dev dep; output `public/codemirror-bundle.js`) |

### IDE emulation (MCP bridge)

On session start `main.js` calls `startMcpServer()`: binds a WebSocket server on a random port, writes a lock file to `~/.claude/ide/`. Claude CLI finds that file, connects, treats WootonPad as an IDE. Diffs arrive as `openDiff` MCP calls; `main.js` forwards them to the renderer over `mcp-open-diff` IPC, `viewer-panel.js` shows them. User's accept/reject/edit decision comes back as `mcpDiffResponse` IPC → `resolvePendingDiff()`.

### Settings

Settings live in SQLite (`settings` table), keyed `"global"` or `"project:<path>"`. Defaults in `SETTING_DEFAULTS` in `main.js`. Renderer always calls `getEffectiveSettings(projectPath)` for merged global+project values.

### Working trees

Which project is a git worktree of which is read from git's own files
(`worktrees.js`, no `git` process), never from the path — a tree can be
anywhere. `groupTrees` marks project entries with `tree` and, on linked ones,
`worktreeOf`, and adds trees nothing was done in yet; the renderer only reads
those (`splitTrees` in `src/vue/worktrees.js`). A project with several trees is
drawn as a group of them, its main tree included. A tree's alias — its label,
what is worked on there — is shown under its folder name (`TreeName.vue`), never
in its place, and is
`wooton-alias` in its folder inside `.git` (git has no description for a tree),
so it goes when the tree does. Its icon and color are `wooton-icon` beside it
(`tree-icons.js` has what can be picked; `TreeGlyph.vue` draws it). Removed trees stay under their project while they
have sessions: the `worktreeParents` setting remembers whose they were. Agents
get `list_worktrees`, `create_worktree`, `set_worktree_alias` and
`remove_worktree` (asks first).

A group's folder counts as a tree of its own here (`group.tree`, `placeAround` in
`main.js`): it is no git repository, so its label and links are in the `groupWork`
setting, and are drawn on the rows of its sessions. What a group session saves or
opens goes with the group, never with one of its projects.

What a tree is for goes past its label (`work-links.js`). Links to tasks and
merge requests are saved in the repository's git config under the branch checked
out there (`branch.<name>.wooton-link`, one line each) — a branch can be in one
tree at a time, so each tree has its own. Task numbers are also read from the
label, or from the branch when the label has none; `taskBaseUrl` (Settings →
Integrations) says where they lead. Shown in the session header, in the side
panel's Working tree pane and on the project page's Links tab (`WorkLinks.vue`), where they can be put in order: the
deepest task and the first request have their status at the end of the tree's row
in the sidebar (`TreeMarks.vue`), or of the project's when it has only the one. Agents get `work_context`, `link_work`, `refresh_links` and, over
all projects, `list_links`. A request opened by a session (`glab mr create`, `gh pr create`, or
a push the server answers with one) is saved from the PostToolUse hook, if its
address is one of the tree's remotes.
Every SDK session has the tools for this, in process (`sessionMcpServer`, six
of `wooton-mcp.js`'s), unless its account has the whole set over Buddy MCP. What
is saved also goes along with a prompt (`workNote` in `main.js`): the first one,
and the next after a change.

### Several accounts at once

The lists show every account's sessions together; the account picked at the top
only decides whose a **new** session is (and whose plans, notes and limits are
on screen). A session belongs to the account whose home holds its transcript:
`sessionAccount(sessionId)` in `main.js` answers which, and everything about a
session — reading its transcript, resuming it, its models, its limits — goes
through that, never `getActiveAccount()`. `accountToRun()` picks the account for
a start. `session-cache.js` takes every account, selected first, and each has
its own watcher (`watchAccount`). Group ids repeat between accounts: find a
group by its folder (`groupAt(projectPath)`). `AccountLabel.vue` names the
account on rows and cards, except the default one.

### WSL-backed accounts

An account may carry `wslDistro`: its Claude home lives inside that WSL
distribution and `configDir` is the Windows UNC view of it. Accounts without the
field behave as before — every helper below is identity for them. Reasoning:
`docs/adr/0002-wsl-backed-accounts.md`.

Three rules, easiest to break first:

1. **The POSIX path is canonical.** `projectPath` is stored, keyed and
   `encodeProjectPath`-hashed in the form Claude wrote into the `.jsonl` — never
   the Windows form. `add-project` normalises a UNC path from the folder picker
   back to POSIX via `canonicalProjectPath()`.
2. **Translate at the fs boundary, never before.** Wrap the argument of every
   `fs.*` call that can get a project path in `hostPath()`; compose paths with
   `projectJoin()` — plain `path.join` on Windows rewrites a POSIX path with
   backslashes and destroys rule 1. Applies to paths arriving from the CLI over
   MCP too.
3. **Anything that runs *in* a project runs in the distribution.** Use
   `projectExecFile()` (or `projectGit()` on top of it), which rewrites
   `(argv, cwd)` into `wsl.exe -d <distro> --cd <cwd> --exec <argv>`. Never a
   shell string: the project path must not meet shell quoting.

What the account owns follows the account, not the Windows home — plans, global
memory files, `/stats`, schedules. Modules that cannot reach
`activeConfigDir()` take an injected `configure({...})` (see the two schedule
modules) instead of pinning a directory at module load.

Change detection for WSL accounts is an mtime-sweep poll: a recursive
`fs.watch` over the 9p share succeeds and then delivers nothing, so its silence
is indistinguishable from no changes.

MCP bridge never connects for a WSL session — check in this order: a Windows
Firewall rule for inbound connections on the `vEthernet (WSL)` adapter, then a
proxy configured inside the distribution. The CLI resolves a proxy for the IDE
socket and honours `NO_PROXY`, so `HTTP_PROXY`/`ALL_PROXY` set in the distro
captures the connection to the host address.

### Signing an account in

The Agent SDK has no login — it runs as whoever the CLI is signed in as. The
account page's **Sign in** runs `claude auth login` as that account
(`account-login-start` in main.js, same env as `runAccountClaude`): the CLI
opens the browser and exits once the redirect reaches it; if the browser does
not open, its fallback link ends in a code, which the page pipes to the CLI's
stdin. Credentials stay where the CLI keeps them (Keychain on macOS).

### Session identity and fork detection

A session spawned with `--fork-session`, or a plan accepted, writes a new
`.jsonl` under a new session UUID. `session-transitions.js` watches active PTY
sessions for new files in their project folder and matches each to its parent
via `forkedFrom` or `parentSessionId` in the JSONL. On a match it re-keys the
active session map and notifies the renderer.

### Group sessions and the Chat tab

A **group session** spans several projects. It runs in its own folder,
`<configDir>/groups/group-N`, holding `wooton-group.json` (name + project list)
and a CLAUDE.md regenerated from it. As far as the CLI and the cache go it is an
ordinary project; `session-cache.js` folds every group folder into one synthetic
entry (`isGroupContainer: true`, projectPath = groups root) and stamps each
session with `group` / `groupProjects`. Hidden from the Projects tab. Rules:

1. `open-terminal` recognises a group path and always starts it as SDK with the
   manifest's projects as `additionalDirectories` — read at start, so a resume
   picks up membership changes.
2. The renderer draws a group session with `GroupAvatar` (tiled member avatars)
   wherever a single project would get `ProjectAvatar`. Its side panel gets a `group` pane (projects, MEMORY.md,
   CLAUDE.md), and the per-tree panes (changes, containers, shell, TODOs) pick
   one member project from a switcher row — the group folder is not a repo.
3. A pending group row goes under the container, not its own folder —
   `injectSessionRow` / `pending.listPath` in `app.js`.

The **Chat tab** (labelled **Buddy**; its id stays `chat`, which the saved
ui_state and the side-panel scope key on) is an SDK session in
`<configDir>/wooton-chat` (hidden from
every list), resumed across restarts, rendered by the same `SessionSdkApp`,
`SessionPanelRail` and `SessionSidePanelApp` via their `session` / `scope="chat"`
props — `side-panel-tabs.js` `tabsFor()` decides which panes each scope gets,
and each scope keeps its own open pane. Its tools are `wooton-mcp.js`, all
pre-approved except `delete_session`, which goes through the normal permission
dialog. It manages and never works: `chatAgent.FORBIDDEN_TOOLS` (Bash,
Glob, Grep, NotebookEdit — it reads projects through its own scoped
`read_project_file`) is enforced as `disallowedTools`, independent of the
system prompt. It always runs in Manual mode (`MANAGER_PERMISSION_MODE`,
picker hidden, `sdk-set-permission-mode` refuses) and defaults to Haiku. The
prompt is editable in Settings → Buddy (`managerChatPrompt`, empty =
default). Its memory is the CLI's own auto-memory
(`<configDir>/projects/<encoded chat dir>/memory/`, MEMORY.md loaded by the
CLI) — the app adds no memory mechanism of its own. Because that memory is
written with Write/Edit, Buddy keeps Read/Write/Edit, fenced to that folder by
`chatAgent.fileToolVerdict` in the PreToolUse hook (`preToolUse` in
sdk-session.js — the only gate that also sees Read, which never prompts). The
side panel's Memory pane lists the real files (`buddy-memory` IPC, folder
watched for `buddy-memory-changed`). The mascot at the foot of its sidebar comes in several
designs (`src/vue/buddy-designs.js`, each with its own palette, picked in
Settings → Buddy): the classic 16×16 robot acts pose by pose in
PixelBuddy.vue, and every other design is rigged instead — its sprite is cut
into eyes, mouth and lights, which `buddy-rig.js` blinks, looks, talks and
bounces for whatever the session is doing. The drones (one per live session)
and the context brain around it are switched off by `DRONES_ON` / `BRAIN_ON`
in PixelBuddy.vue — the code is kept, only not drawn. Over its
chat sit five quick questions (`buddyPrompts`, defaults in
`src/vue/buddy-suggestions.js`, rewritten in Settings → Buddy); clicking one
types it into the composer rather than sending it. It links
sessions and projects as `@session:<uuid>` / `@project:<path>` — `@` in its
composer completes the project half (`project-mentions.js`), where the same
key completes a file in an ordinary session; `chat-text.js`
turns those into chips in assistant text too. Sessions it starts arrive in the
renderer as `external-session-started`.

### TODO notes

Account notes (`account-notes.js`, `<configDir>/notes/*.md`) carry due dates:
a list deadline as a `due:` frontmatter key, an item's own as a
`due:YYYY-MM-DD` token on its line (`📅 YYYY-MM-DD` read too). One set of
rules in `todo-due.js`, required by main and bundled into the renderer, so
chips, the rail badge and Buddy's `todo_agenda` agree on what is overdue — a
done item or a finished list is never late. `archived: true` in the header
puts a note away: out of lists, badges and the agenda, still on disk.

### Unread counters, notifications, menu bar

- **Unread** (`src/vue/unread.js`, setting `unreadCounters`, off by default):
  per session, `assistantCount` from the cache (one per API message —
  `read-session-file.js` folds consecutive blocks of one message id) minus the
  count seen when it was last on screen (localStorage `unreadSeen`). First
  sight and switching the feature on start at "all read". Buddy is counted from
  its live stream (it has no cache row). Drawn on session rows, board cards and
  as tab badges: grey while the session is mid-turn (`unreadStillComing`, the
  board's own lanes), the accent once it is done or waiting on you. The Active
  rail badge shows the same number, only in those two lanes.
- **Notifications** (`session-alerts.js`, fed by the `SessionStatusTracker`
  onChange in main): `requires_action` always notifies (sound via
  `notifySound`); a turn ending notifies only after `notifyMinWorkSeconds`.
  Never for the session on screen in a focused window — the renderer reports
  it as `visible-session`. Clicks come back as `open-session-from-outside`.
  Running from source, the Electron in node_modules is only linker-signed, and
  macOS then refuses `UNUserNotificationCenter` ("UNErrorDomain error 1") — so
  `scripts/sign-dev-electron.js` (postinstall, and `npm start`) re-signs that
  bundle ad-hoc, which is enough to make native notifications work and be
  clickable. It skips while that Electron is running; main.js keeps an
  AppleScript fallback for when the native path is refused anyway, and those
  banners cannot open the session. The packaged app has the same problem
  unless electron-builder signs it: `build.mac.identity` is `"-"` (ad-hoc —
  there is no Developer ID). Without it the release job
  (`CSC_IDENTITY_AUTO_DISCOVERY=false`) skips signing and ships a
  linker-signed bundle that never gets a native notification.
- **Usage stats** (`usage-ledger.js` + `usage-stats.js`, drawn by
  `UsageStats.vue` on the account page and a project's Stats tab): tokens
  per project per day come from the transcripts (subagents included) into
  `usage_messages`, one row per API message id so forks and multi-line
  replies count once; `usage_files` remembers how far each file was read.
  The plan's `five_hour`/`seven_day` meters are recorded into
  `limit_observations` — from every usage API answer the app gets, from SDK
  `rate_limit_event`s, and from a poll of the active account (5 min while
  busy, 30 idle; backs off on 429). Nothing else keeps them: no history before
  the app first ran with this. A project's share of the limit is an estimate:
  each rise between two readings of one window is split over the replies sent
  in that interval, weighted by API price; a rise with no reply behind it is
  "Outside this app". Worktrees count as their project, the chat folder as
  Buddy, a group folder as its group.
- **Menu bar** (`tray-status.js`, setting `trayIcon`, macOS): idle ring,
  spinning arc while any live session runs, orange disc while one waits; its
  menu lists them. Follows the setting on save (`set-setting` for `global`).
