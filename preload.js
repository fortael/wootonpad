const { contextBridge, ipcRenderer, webUtils } = require('electron');

/**
 * Register an IPC listener and hand back the way to remove it.
 *
 * The `_event` argument is dropped rather than forwarded: it carries a
 * `sender` the renderer has no business holding, and every caller here only
 * ever wanted the payload.
 *
 * @param {string} channel
 * @param {(...args: unknown[]) => void} callback
 * @returns {() => void} unsubscribe — safe to call more than once
 */
function subscribe(channel, callback) {
  const handler = (_event, ...args) => callback(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('api', {
  // Invoke (request-response)
  getPlans: () => ipcRenderer.invoke('get-plans'),
  getPlansDir: () => ipcRenderer.invoke('get-plans-dir'),
  readPlan: (filename) => ipcRenderer.invoke('read-plan', filename),
  savePlan: (filePath, content) => ipcRenderer.invoke('save-plan', filePath, content),
  // Account notes / TODO lists — stored in the active account's Claude home,
  // never in a project. Every call takes a bare filename; the main process
  // resolves it inside that directory and refuses anything that escapes.
  getNotes: () => ipcRenderer.invoke('get-notes'),
  readNote: (filename) => ipcRenderer.invoke('read-note', filename),
  saveNote: (filePath, content) => ipcRenderer.invoke('save-note', filePath, content),
  createNote: (options) => ipcRenderer.invoke('create-note', options),
  deleteNote: (filename) => ipcRenderer.invoke('delete-note', filename),
  toggleNoteTodo: (filename, index) => ipcRenderer.invoke('toggle-note-todo', filename, index),
  setNoteProjects: (filename, projectPaths) => ipcRenderer.invoke('set-note-projects', filename, projectPaths),
  setNoteTodoDue: (filename, index, due) => ipcRenderer.invoke('set-note-todo-due', filename, index, due),
  setNoteDue: (filename, due) => ipcRenderer.invoke('set-note-due', filename, due),
  setNoteArchived: (filename, archived) => ipcRenderer.invoke('set-note-archived', filename, archived),
  refreshStats: () => ipcRenderer.invoke('refresh-stats'),
  getMemories: () => ipcRenderer.invoke('get-memories'),
  // `{ visible, all }` — the archive-filtered tree and the unfiltered one, from
  // one pass over the cache. Both are needed on every refresh and neither can be
  // derived from the other here; see buildProjectSets in session-cache.js.
  getProjectSets: () => ipcRenderer.invoke('get-project-sets'),
  getActiveSessions: () => ipcRenderer.invoke('get-active-sessions'),
  getSessionStatuses: () => ipcRenderer.invoke('get-session-statuses'),
  getActiveTerminals: () => ipcRenderer.invoke('get-active-terminals'),
  stopSession: (id) => ipcRenderer.invoke('stop-session', id),
  toggleStar: (id) => ipcRenderer.invoke('toggle-star', id),
  renameSession: (id, name) => ipcRenderer.invoke('rename-session', id, name),
  archiveSession: (id, archived) => ipcRenderer.invoke('archive-session', id, archived),
  // Deletes the .jsonl as well as the cache rows. Unrecoverable — the caller
  // confirms first.
  deleteSession: (id, projectPath) => ipcRenderer.invoke('delete-session', id, projectPath),
  // Aggregated facts about one session, read from its transcript on demand.
  getSessionMeta: (id) => ipcRenderer.invoke('get-session-meta', id),
  openTerminal: (id, projectPath, isNew, sessionOptions) => ipcRenderer.invoke('open-terminal', id, projectPath, isNew, sessionOptions),
  search: (type, query, titleOnly) => ipcRenderer.invoke('search', type, query, titleOnly),
  readSessionJsonl: (sessionId) => ipcRenderer.invoke('read-session-jsonl', sessionId),
  // Sub-agents a session spawned with the Task tool. They have transcripts but
  // no session rows, so they appear only in the session's side panel.
  getSessionSubagents: (sessionId) => ipcRenderer.invoke('get-session-subagents', sessionId),
  // Live updates for the Background tasks pane while it is open — see main.js.
  watchSubagents: (sessionId) => ipcRenderer.invoke('watch-subagents', sessionId),
  unwatchSubagents: (sessionId) => ipcRenderer.invoke('unwatch-subagents', sessionId),
  onSubagentsChanged: (callback) => subscribe('subagents-changed', callback),
  readSubagentJsonl: (sessionId, agentId) => ipcRenderer.invoke('read-subagent-jsonl', sessionId, agentId),
  getSubagentCounts: (sessionIds) => ipcRenderer.invoke('get-subagent-counts', sessionIds),
  // One window of a transcript, newest first. `before` pages upward; a window
  // never spans a `/compact` boundary — see transcript-window.js.
  readSessionTranscript: (sessionId, opts) => ipcRenderer.invoke('read-session-transcript', sessionId, opts),
  // Everything the chat's timeline rail draws: compacts, errors, day changes
  // and the end of each turn.
  sessionLandmarks: (sessionId) => ipcRenderer.invoke('session-landmarks', sessionId),
  sessionPlan: (sessionId) => ipcRenderer.invoke('session-plan', sessionId),
  sessionChanges: (sessionId) => ipcRenderer.invoke('session-changes', sessionId),
  sessionPlanShots: (sessionId, planId, stepKey) => ipcRenderer.invoke('session-plan-shots', sessionId, planId, stepKey),
  sessionPlanStep: (sessionId, planId, stepKey) => ipcRenderer.invoke('session-plan-step', sessionId, planId, stepKey),
  // Which record a moment in time is, so a chat that has released its oldest
  // messages knows where to page from.
  sessionRecordAt: (sessionId, ms) => ipcRenderer.invoke('session-record-at', sessionId, ms),

  // Settings
  getSetting: (key) => ipcRenderer.invoke('get-setting', key),
  setSetting: (key, value) => ipcRenderer.invoke('set-setting', key, value),

  // Multi-account
  getAccounts: () => ipcRenderer.invoke('get-accounts'),
  createAccount: (name) => ipcRenderer.invoke('create-account', name),
  discoverWslClaudeHomes: () => ipcRenderer.invoke('discover-wsl-claude-homes'),
  createWslAccount: (distro, name) => ipcRenderer.invoke('create-wsl-account', distro, name),
  renameAccount: (id, name) => ipcRenderer.invoke('rename-account', id, name),
  deleteAccount: (id) => ipcRenderer.invoke('delete-account', id),
  getActiveAccountId: () => ipcRenderer.invoke('get-active-account-id'),
  setActiveAccountId: (id) => ipcRenderer.invoke('set-active-account-id', id),
  getAccountsUsage: () => ipcRenderer.invoke('get-accounts-usage'),
  // Account detail panel. readAccountConfigFile only reaches an allowlisted
  // file inside that account's own configDir — it is not a general file read.
  getAccountDetail: (id) => ipcRenderer.invoke('get-account-detail', id),
  readAccountConfigFile: (id, name) => ipcRenderer.invoke('read-account-config-file', id, name),
  checkAccountAuth: (id) => ipcRenderer.invoke('check-account-auth', id),
  // `claude auth login` as that account — see account-login-start in main.js.
  startAccountLogin: (id, opts) => ipcRenderer.invoke('account-login-start', id, opts),
  sendAccountLoginCode: (id, code) => ipcRenderer.invoke('account-login-code', id, code),
  cancelAccountLogin: (id) => ipcRenderer.invoke('account-login-cancel', id),
  onAccountLoginEvent: (callback) => subscribe('account-login-event', callback),
  getAccountStats: (id) => ipcRenderer.invoke('get-account-stats', id),
  // Tokens and plan-limit share per project (usage-stats.js). accountId null =
  // the active account.
  getUsageStats: (accountId, opts) => ipcRenderer.invoke('usage-stats', accountId, opts),
  getUsageInterval: (accountId, from, to) => ipcRenderer.invoke('usage-interval', accountId, from, to),
  // MCP servers and plugins configured in that account's Claude home.
  // checkAccountMcp takes an inventory id, never a command: what runs is read
  // back from the account's own files in the main process.
  kibanaServers: () => ipcRenderer.invoke('kibana-servers'),
  getAccountMcp: (id) => ipcRenderer.invoke('get-account-mcp', id),
  checkAccountMcp: (id, serverId) => ipcRenderer.invoke('check-account-mcp', id, serverId),
  addAccountMcp: (id, definition) => ipcRenderer.invoke('add-account-mcp', id, definition),
  removeAccountMcp: (id, name, scope) => ipcRenderer.invoke('remove-account-mcp', id, name, scope),
  moveAccountMcp: (id, name) => ipcRenderer.invoke('move-account-mcp', id, name),
  // Connectors of claude.ai's directory (connector-directory.js). Connecting
  // names one by its directory id; signing in happens in the browser and comes
  // back as events: 'waiting' (with the link), 'done', 'failed', 'cancelled'.
  getConnectorDirectory: (query) => ipcRenderer.invoke('connector-directory', query),
  connectConnector: (id, connectorId, url) => ipcRenderer.invoke('connector-connect', id, connectorId, url),
  startMcpLogin: (id, name) => ipcRenderer.invoke('account-mcp-login', id, name),
  cancelMcpLogin: (id) => ipcRenderer.invoke('account-mcp-login-cancel', id),
  onMcpLoginEvent: (callback) => subscribe('account-mcp-login-event', callback),
  // Plugin marketplaces. The catalogue is read from the marketplace checkouts
  // already on disk; installing runs `claude plugin …` as that account.
  getPluginCatalog: (id, options) => ipcRenderer.invoke('get-plugin-catalog', id, options),
  pluginCommand: (id, action, options) => ipcRenderer.invoke('plugin-command', id, action, options),
  accountModsPlan: (id) => ipcRenderer.invoke('account-mods-plan', id),
  accountCopyMods: (id) => ipcRenderer.invoke('account-copy-mods', id),
  getHomedir: () => ipcRenderer.invoke('get-homedir'),
  getEffectiveSettings: (projectPath) => ipcRenderer.invoke('get-effective-settings', projectPath),
  runScheduleNow: (filePath) => ipcRenderer.invoke('run-schedule-now', filePath),
  getShellProfiles: () => ipcRenderer.invoke('get-shell-profiles'),

  browseFolder: () => ipcRenderer.invoke('browse-folder'),
  addProject: (projectPath) => ipcRenderer.invoke('add-project', projectPath),
  // Every subfolder of one folder, as projects — and the ~/*Projects folders
  // worth offering for that.
  addProjectsInFolder: (dir) => ipcRenderer.invoke('add-projects-in-folder', dir),
  suggestProjectFolders: () => ipcRenderer.invoke('suggest-project-folders'),
  removeProject: (projectPath) => ipcRenderer.invoke('remove-project', projectPath),
  // `{ force: true }` overrides every polling interval — see project-polling.js.
  getProjectInfo: (projectPath, opts) => ipcRenderer.invoke('get-project-info', projectPath, opts),
  getProjectDetail: (projectPath) => ipcRenderer.invoke('get-project-detail', projectPath),
  // Per-project flags: `{ hasCompose, composeCheckedAt, archived }` by path.
  getProjectMeta: () => ipcRenderer.invoke('get-project-meta'),
  setProjectArchived: (projectPath, archived) => ipcRenderer.invoke('set-project-archived', projectPath, archived),
  getProjectGitCache: (projectPath) => ipcRenderer.invoke('get-project-git-cache', projectPath),
  // Working-tree diff only — cheap enough to poll. See main.js.
  getProjectChanges: (projectPath) => ipcRenderer.invoke('get-project-changes', projectPath),
  externalEditors: (projectPath) => ipcRenderer.invoke('external-editors', projectPath),
  chooseExternalEditor: (projectPath, id) => ipcRenderer.invoke('choose-external-editor', projectPath, id),
  openInExternalEditor: (projectPath, id, filePath) => ipcRenderer.invoke('open-in-external-editor', projectPath, id, filePath),
  getFileDiff: (projectPath, filePath) => ipcRenderer.invoke('get-file-diff', projectPath, filePath),
  gitBranches: (projectPath) => ipcRenderer.invoke('git-branches', projectPath),
  gitCheckout: (projectPath, branch) => ipcRenderer.invoke('git-checkout', projectPath, branch),
  gitFetch: (projectPath) => ipcRenderer.invoke('git-fetch', projectPath),
  gitPull: (projectPath) => ipcRenderer.invoke('git-pull', projectPath),
  gitCommit: (projectPath, message, paths) => ipcRenderer.invoke('git-commit', projectPath, message, paths),
  gitPush: (projectPath) => ipcRenderer.invoke('git-push', projectPath),
  gitAdd: (projectPath, paths) => ipcRenderer.invoke('git-add', projectPath, paths),
  gitCreateBranch: (projectPath, branchName, checkout) => ipcRenderer.invoke('git-create-branch', projectPath, branchName, checkout),
  getProjectAvatar: (projectPath) => ipcRenderer.invoke('get-project-avatar', projectPath),
  fetchGitlabAvatar: (projectPath, remoteUrl) => ipcRenderer.invoke('fetch-gitlab-avatar', projectPath, remoteUrl),
  gitGenerateCommitMsg: (projectPath, style) => ipcRenderer.invoke('git-generate-commit-msg', projectPath, style),
  // sessions: [{ sessionId, projectPath, title }] — whatever the board is
  // currently showing. Resolves { ok: true, summaries: [{ sessionId, summary }] }
  // or { ok: false, error }.
  // options: { detail } — one session asked for from its own menu gets the
  // whole prompt budget and a longer answer.
  boardSummarizeSessions: (sessions, options) => ipcRenderer.invoke('board-summarize-sessions', sessions, options),
  // Kills the summarize run in flight; resolves the pending call as cancelled.
  boardSummarizeAbort: () => ipcRenderer.invoke('board-summarize-abort'),
  getGitUserInfo: (projectPath) => ipcRenderer.invoke('get-git-user-info', projectPath),
  setProjectHidden: (projectPath, hidden) => ipcRenderer.invoke('set-project-hidden', projectPath, hidden),
  // What is being worked on in a working tree — worktrees.js.
  setWorkLinks: (folder, change) => ipcRenderer.invoke('set-work-links', folder, change),
  getLinkStatuses: () => ipcRenderer.invoke('get-link-statuses'),
  refreshLinkStatuses: (folder, opts) => ipcRenderer.invoke('refresh-link-statuses', folder, opts),
  onLinkStatusesChanged: (callback) => subscribe('link-statuses-changed', callback),
  setWorktreeAlias: (folder, alias) => ipcRenderer.invoke('set-worktree-alias', folder, alias),
  setWorktreeGlyph: (folder, glyph) => ipcRenderer.invoke('set-worktree-glyph', folder, glyph),
  createWorktree: (folder, options) => ipcRenderer.invoke('create-worktree', folder, options),
  deleteWorktree: (projectPath, worktreePath) => ipcRenderer.invoke('delete-worktree', projectPath, worktreePath),
  getFileTree: (projectPath) => ipcRenderer.invoke('get-file-tree', projectPath),
  listPathCompletions: (projectPath, token) => ipcRenderer.invoke('list-path-completions', projectPath, token),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),

  // Send (fire-and-forget)
  setAppTheme: (theme) => ipcRenderer.send('app-theme', theme),
  sendInput: (id, data) => ipcRenderer.send('terminal-input', id, data),
  resizeTerminal: (id, cols, rows) => ipcRenderer.send('terminal-resize', id, cols, rows),
  closeTerminal: (id) => ipcRenderer.send('close-terminal', id),

  // Listeners (main → renderer)
  //
  // Every one of these returns its own unsubscribe. A component that mounts
  // once per session — SessionSdkApp is keyed by session id — would otherwise
  // leave a live listener behind on every switch, and those stale closures do
  // not go quiet: they read the session id off the shared store, so the guard
  // at the top of each handler still passes and the whole render runs again
  // for every message, once per mount the app has ever made.
  onTerminalData: (callback) => subscribe('terminal-data', callback),
  onSessionDetected: (callback) => subscribe('session-detected', callback),
  onProcessExited: (callback) => subscribe('process-exited', callback),
  onTerminalNotification: (callback) => subscribe('terminal-notification', callback),
  onSessionStatus: (callback) => subscribe('session-status', callback),
  onWindowFullscreen: (callback) => subscribe('window-fullscreen', callback),
  // SDK-backed sessions: the conversation as structured messages, where a PTY
  // session sends terminal bytes over `terminal-data`.
  onSdkMessage: (callback) => subscribe('sdk-message', callback),
  onSdkPermissionRequest: (callback) => subscribe('sdk-permission-request', callback),
  onSdkPermissionCancelled: (callback) => subscribe('sdk-permission-cancelled', callback),
  sdkPermissionResponse: (requestId, decision) => {
    ipcRenderer.send('sdk-permission-response', requestId, decision);
  },
  // An MCP server asking the user directly — a form or a sign-in link. Same
  // pause as a permission prompt, a different reply shape.
  onSdkElicitationRequest: (callback) => subscribe('sdk-elicitation-request', callback),
  sdkElicitationResponse: (requestId, decision) => {
    ipcRenderer.send('sdk-elicitation-response', requestId, decision);
  },
  // A blocking dialog the CLI asked this app to draw — today the offer to
  // retry a refused turn on the fallback model.
  onSdkDialogRequest: (callback) => subscribe('sdk-dialog-request', callback),
  sdkDialogResponse: (requestId, decision) => {
    ipcRenderer.send('sdk-dialog-response', requestId, decision);
  },
  // What this session is still stopped on, for a renderer that just reloaded.
  sdkPendingRequests: (sessionId) => ipcRenderer.invoke('sdk-pending-requests', sessionId),
  // How many sessions want something, for the dock badge — and which ones are
  // blocked, so a newly blocked one can bounce the icon. See main.js.
  reportAttention: (summary) => ipcRenderer.send('attention-summary', summary),
  // Which session is on screen, so a notification about it is not sent — and
  // the way back in when one is clicked, or picked from the menu-bar list.
  reportVisibleSession: (sessionId) => ipcRenderer.send('visible-session', sessionId || null),
  // Settings → Notifications → Try it: a real one, and which way it went.
  onOpenTerminalIn: (callback) => subscribe('open-terminal-in', callback),
  notificationPermission: () => ipcRenderer.invoke('notification-permission'),
  openNotificationSettings: () => ipcRenderer.invoke('open-notification-settings'),
  testNotification: (opts) => ipcRenderer.invoke('test-notification', opts),
  onOpenSessionFromOutside: (callback) => subscribe('open-session-from-outside', callback),
  // A whole prompt for an SDK session. `content` is a string, or the Messages
  // API content blocks a prompt with a pasted image needs — see
  // composer-attachments.js. `sendInput` above stays the PTY's channel.
  sdkSendPrompt: (sessionId, content, uuid) => ipcRenderer.invoke('sdk-send-prompt', sessionId, content, uuid),
  sdkQueuedPrompts: (sessionId) => ipcRenderer.invoke('sdk-queued-prompts', sessionId),
  sdkSendQueuedNow: (sessionId, uuid) => ipcRenderer.invoke('sdk-send-queued-now', sessionId, uuid),
  sdkRewindFiles: (sessionId, messageId, dryRun) => ipcRenderer.invoke('sdk-rewind-files', sessionId, messageId, dryRun),
  projectInstructions: (projectPath) => ipcRenderer.invoke('project-instructions', projectPath),
  readProjectInstructions: (projectPath, scope) => ipcRenderer.invoke('read-project-instructions', projectPath, scope),
  saveProjectInstructions: (projectPath, scope, content) => ipcRenderer.invoke('save-project-instructions', projectPath, scope, content),
  setAccountMcpEnabled: (accountId, name, enabled) => ipcRenderer.invoke('set-account-mcp-enabled', accountId, name, enabled),
  reconnectAccountMcp: (accountId, name) => ipcRenderer.invoke('reconnect-account-mcp', accountId, name),
  sdkSuggestion: (sessionId) => ipcRenderer.invoke('sdk-suggestion', sessionId),
  sdkTasks: (sessionId) => ipcRenderer.invoke('sdk-tasks', sessionId),
  sdkStopTask: (sessionId, taskId) => ipcRenderer.invoke('sdk-stop-task', sessionId, taskId),
  sdkTaskOutput: (sessionId, taskId) => ipcRenderer.invoke('sdk-task-output', sessionId, taskId),
  sdkBackgroundTask: (sessionId, toolUseId) => ipcRenderer.invoke('sdk-background-task', sessionId, toolUseId),
  onSdkTasksChanged: (callback) => subscribe('sdk-tasks-changed', callback),
  sdkInterrupt: (sessionId) => ipcRenderer.invoke('sdk-interrupt', sessionId),
  sdkSetPermissionMode: (sessionId, mode) => ipcRenderer.invoke('sdk-set-permission-mode', sessionId, mode),
  sdkCommands: (sessionId) => ipcRenderer.invoke('sdk-commands', sessionId),
  sdkModels: (sessionId) => ipcRenderer.invoke('sdk-models', sessionId),
  apiModels: () => ipcRenderer.invoke('api-models'),
  getUnreadSeen: () => ipcRenderer.invoke('unread-seen-get'),
  setUnreadSeen: (map) => ipcRenderer.invoke('unread-seen-set', map),
  sdkSetModel: (sessionId, model) => ipcRenderer.invoke('sdk-set-model', sessionId, model),
  sdkRemoteState: (sessionId) => ipcRenderer.invoke('sdk-remote-state', sessionId),
  sdkSetRemote: (sessionId, enabled, name) => ipcRenderer.invoke('sdk-set-remote', sessionId, enabled, name),
  sdkSetEffort: (sessionId, effort) => ipcRenderer.invoke('sdk-set-effort', sessionId, effort),
  sdkModRequest: (sessionId, body) => ipcRenderer.invoke('sdk-mod-request', sessionId, body),
  sdkContextUsage: (sessionId) => ipcRenderer.invoke('sdk-context-usage', sessionId),
  onSessionForked: (callback) => {
    ipcRenderer.on('session-forked', (_event, oldId, newId, info) => callback(oldId, newId, info || {}));
  },

  // An agent renamed a session — wooton-mcp.js rename_session.
  onSessionRenamed: (callback) => subscribe('session-renamed', callback),

  // Group sessions — one session over several projects. See session-groups.js.
  listSessionGroups: () => ipcRenderer.invoke('list-session-groups'),
  getSessionGroup: (groupId) => ipcRenderer.invoke('get-session-group', groupId),
  createSessionGroup: (options) => ipcRenderer.invoke('create-session-group', options),
  setGroupProjects: (groupId, projects) => ipcRenderer.invoke('set-group-projects', groupId, projects),

  // The Chat tab's assistant — see chat-agent.js.
  managerChatEnsure: () => ipcRenderer.invoke('manager-chat-ensure'),
  managerChatReset: () => ipcRenderer.invoke('manager-chat-reset'),
  // Same conversation, restarted — so an edited system prompt takes effect.
  managerChatRestart: () => ipcRenderer.invoke('manager-chat-restart'),
  managerChatDefaultPrompt: () => ipcRenderer.invoke('manager-chat-default-prompt'),
  managerChatDefaultStyle: () => ipcRenderer.invoke('manager-chat-default-style'),
  // Dev builds only: the assistant's tools, and a way to run the read-only ones.
  // Buddy's tools over local HTTP, for agents outside the app — buddy-mcp.js.
  accountBuddyMcp: (accountId, add) => ipcRenderer.invoke('account-buddy-mcp', accountId, add),
  buddyMcpStatus: () => ipcRenderer.invoke('buddy-mcp-status'),
  buddyMcpSet: (enabled) => ipcRenderer.invoke('buddy-mcp-set', enabled),
  buddyMcpChangePort: () => ipcRenderer.invoke('buddy-mcp-change-port'),
  onBuddyMcpChanged: (callback) => subscribe('buddy-mcp-changed', callback),
  wootonMcpTools: () => ipcRenderer.invoke('wooton-mcp-tools'),
  wootonMcpRun: (name, args) => ipcRenderer.invoke('wooton-mcp-run', name, args),
  // A session the assistant started. The renderer adds its row; it does not
  // switch to it, because the user is still talking to the assistant.
  onExternalSessionStarted: (callback) => subscribe('external-session-started', callback),
  // A note written from outside the notes UI — the assistant's create_todo.
  onNotesChanged: (callback) => subscribe('notes-changed', callback),
  // Buddy's auto-memory folder, as files — and word when any of them changes.
  buddyMemory: () => ipcRenderer.invoke('buddy-memory'),
  onBuddyMemoryChanged: (callback) => subscribe('buddy-memory-changed', callback),
  // What the Buddy conversation has cost so far, and each update to it.
  buddySpend: () => ipcRenderer.invoke('buddy-spend'),
  onBuddySpendChanged: (callback) => subscribe('buddy-spend-changed', callback),
  onProjectsChanged: (callback) => {
    ipcRenderer.on('projects-changed', () => callback());
  },
  // A session's work changed its project's working tree — git-refresh.js.
  onProjectGitChanged: (callback) => subscribe('project-git-changed', callback),
  onProjectInfoUpdated: (callback) => {
    ipcRenderer.on('project-info-updated', (_event, path, data) => callback(path, data));
  },
  onProjectInfoLoading: (callback) => {
    ipcRenderer.on('project-info-loading', (_event, path) => callback(path));
  },
  // File drag-and-drop
  getPathForFile: (file) => webUtils.getPathForFile(file),

  // Platform
  platform: process.platform,

  // App version
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),

  // Auto-updater
  updaterCheck: () => ipcRenderer.invoke('updater-check'),
  updaterInstall: () => ipcRenderer.invoke('updater-install'),
  onUpdaterEvent: (callback) => subscribe('updater-event', callback),

  // MCP bridge (main → renderer)
  onMcpOpenDiff: (callback) => {
    ipcRenderer.on('mcp-open-diff', (_event, sessionId, diffId, data) => callback(sessionId, diffId, data));
  },
  onMcpOpenFile: (callback) => {
    ipcRenderer.on('mcp-open-file', (_event, sessionId, data) => callback(sessionId, data));
  },
  onMcpCloseAllDiffs: (callback) => {
    ipcRenderer.on('mcp-close-all-diffs', (_event, sessionId) => callback(sessionId));
  },
  onMcpCloseTab: (callback) => {
    ipcRenderer.on('mcp-close-tab', (_event, sessionId, diffId) => callback(sessionId, diffId));
  },

  // MCP bridge (renderer → main)
  mcpDiffResponse: (sessionId, diffId, action, editedContent) => {
    ipcRenderer.send('mcp-diff-response', sessionId, diffId, action, editedContent);
  },
  readFileForPanel: (filePath) => ipcRenderer.invoke('read-file-for-panel', filePath),
  saveFileForPanel: (filePath, content) => ipcRenderer.invoke('save-file-for-panel', filePath, content),
  watchFile: (filePath) => ipcRenderer.invoke('watch-file', filePath),
  unwatchFile: (filePath) => ipcRenderer.invoke('unwatch-file', filePath),
  onFileChanged: (callback) => subscribe('file-changed', callback),
  onLaunchProjectSession: (callback) => {
    ipcRenderer.on('launch-project-session', (_event, projectPath, continueSession) => callback(projectPath, continueSession));
  },
});
