<template>
  <div class="pv-root" v-if="project">

    <!-- ── Diff / File view (full-screen overlay) ──────────────────── -->
    <template v-if="activeDiff || activeFile">
      <div class="pv-diff-nav">
        <button class="pv-nav-btn pv-nav-back" @click="closeOverlay">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          Back
        </button>
        <span class="pv-nav-file">
          <span class="pv-nav-filename">{{ overlayTitle }}</span>
          <span class="pv-nav-filepath">{{ overlayPath }}</span>
        </span>
        <template v-if="activeDiff">
          <span v-if="gitMessage" class="pv-git-msg" :class="{ error: gitError }">{{ gitMessage }}</span>
          <div class="pv-diff-modes" role="group" aria-label="Diff view">
            <button
              v-for="m in DIFF_MODES"
              :key="m.id"
              type="button"
              class="pv-diff-mode"
              :class="{ 'is-active': diffMode === m.id }"
              :aria-pressed="diffMode === m.id"
              :title="m.title"
              @click="setDiffMode(m.id)"
            >{{ m.label }}</button>
          </div>
          <EditorPicker :external="external" :file="activeDiff.filePath" @error="showGitMsg($event, true)" />
          <div class="pv-nav-arrows">
            <button class="pv-nav-btn" @click="prevFile" :disabled="currentFileIndex <= 0" title="Previous file">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <span class="pv-nav-counter">{{ currentFileIndex + 1 }} / {{ changedFiles.length }}</span>
            <button class="pv-nav-btn" @click="nextFile" :disabled="currentFileIndex >= changedFiles.length - 1" title="Next file">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
            </button>
          </div>
        </template>
        <template v-if="activeFile">
          <button class="pv-nav-btn pv-save-btn" @click="saveFile" :disabled="!fileModified || fileSaving">
            {{ fileSaving ? 'Saving…' : 'Save' }}
          </button>
        </template>
      </div>
      <div ref="diffContainerRef" class="pv-diff-container"></div>
    </template>

    <!-- ── Main panel ─────────────────────────────────────────────── -->
    <template v-else>
      <!-- Header -->
      <div class="pv-header">
        <ProjectAvatar class="pv-avatar" :project-path="project.projectPath" />
        <div class="pv-title-wrap">
          <div class="pv-name">
            {{ projectName }}
            <span v-if="worktrees.length > 1" class="pv-wt-count-badge" :title="`${worktrees.length} working trees`">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>
              {{ worktrees.length }}
            </span>
            <span v-if="unpushedCount" class="pv-header-unpushed-badge" :title="`${unpushedCount} unpushed commit${unpushedCount > 1 ? 's' : ''}`">{{ unpushedCount }}</span>
          </div>
          <div class="pv-path">{{ viewedPath }}</div>
        </div>
        <button class="pv-new-btn" @click="newSession($event)">+ New session</button>
      </div>

      <!-- Tabs. The app's own tab row rather than a second one that looks
           almost like it — the list/grid switch is hidden, the actions slot
           carries whatever the open tab needs. -->
      <FilterTabs
        class="sbx-filtertabs--no-views pv-filtertabs"
        :tabs="TABS"
        :active="activeTab"
        @select="activeTab = $event"
      >
        <template #actions>
          <!-- On the overview it leads the git bar, next to the branch. -->
          <TreePicker v-if="activeTab !== 'overview'" :trees="worktrees" :path="viewedPath" @pick="setViewedPath" @remove="deleteWorktree" @error="showGitMsg($event, true)" />
          <button
            v-if="activeTab === 'sessions'"
            type="button"
            class="sbx-board__toggle"
            :class="{ 'is-active': store.highlightFresh }"
            :aria-pressed="store.highlightFresh"
            data-tooltip="Fade cards by how long ago the session last did anything"
            @click="store.highlightFresh = !store.highlightFresh"
          >Highlight fresh</button>
        </template>
      </FilterTabs>

      <div class="pv-tab-body">
        <div v-if="loading" class="pv-loading">Loading…</div>

        <!-- ── OVERVIEW TAB ──────────────────────────────────────── -->
        <template v-else-if="activeTab === 'overview' && detail">
          <!-- Git toolbar -->
          <div class="pv-git-toolbar">
            <TreePicker :trees="worktrees" :path="viewedPath" @pick="setViewedPath" @remove="deleteWorktree" @error="showGitMsg($event, true)" />
            <div class="pv-branch-wrap">
              <svg class="pv-branch-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>
              <select class="pv-branch-select" :value="detail.branch" @change="switchBranch($event.target.value)" :disabled="gitBusy">
                <optgroup label="Local">
                  <!-- Git keeps a branch to one tree at a time. -->
                  <option v-for="b in branches" :key="b" :value="b" :disabled="!!takenBranches[b]">{{ takenBranches[b] ? `${b} — in ${takenBranches[b]}` : b }}</option>
                </optgroup>
                <optgroup v-if="remoteBranches.length" label="Remote">
                  <option v-for="b in remoteBranches" :key="b" :value="b">{{ b }}</option>
                </optgroup>
              </select>
            </div>
            <button class="pv-git-btn" @click="doFetch" :disabled="gitBusy" title="git fetch --prune">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
              Fetch
            </button>
            <button class="pv-git-btn" @click="doPull" :disabled="gitBusy" title="git pull">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>
              Pull
            </button>
            <button class="pv-git-btn" @click="showCreateBranch = true" :disabled="gitBusy" title="Create new branch">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
              Branch
            </button>
            <button class="pv-git-btn" @click="showCreateTree = true" :disabled="gitBusy" title="Check out a branch in a folder of its own, next to this one">
              <SbIcon name="folder-tree" :size="13" />
              Tree
            </button>
            <button class="pv-git-btn" @click="refreshStats" :disabled="statsRefreshing" title="Refresh git stats">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" :style="statsRefreshing ? 'animation:pv-spin 1s linear infinite' : ''"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
              Refresh
            </button>
            <span v-if="gitMessage" class="pv-git-msg" :class="{ error: gitError }">{{ gitMessage }}</span>
            <span v-if="detail.totalAdded || detail.totalDeleted" class="pv-git-stats">
              <span class="pv-added" v-if="detail.totalAdded">+{{ detail.totalAdded }}</span>
              <span class="pv-deleted" v-if="detail.totalDeleted">−{{ detail.totalDeleted }}</span>
            </span>
          </div>

          <!-- What the forge offered after the last push. Its own row: the git
               bar above wraps as it is, and this is the one thing there that
               is worth acting on. -->
          <PushLinkNotice :link="pushLink" @dismiss="pushLink = null" />

          <div class="pv-overview-grid">
            <!-- Left: changed files + commit -->
            <div class="pv-col-left">
              <!-- Changed files -->
              <div class="pv-card" v-if="detail.changedFiles.length || untrackedFiles.length">
                <div class="pv-card-title">
                  <span>Uncommitted changes</span>
                  <span class="pv-count-badge">{{ detail.changedFiles.length }}</span>
                  <EditorPicker :external="external" @error="showGitMsg($event, true)" />
                </div>
                <div class="pv-file-list">
                  <!-- Same tree the session side panel draws — see
                       ChangeTree.vue and file-tree.js. -->
                  <ChangeTree
                    :files="detail.changedFiles"
                    :untracked="untrackedFiles"
                    :open-untracked="!!external.editor"
                    :hidden-count="hiddenNoise"
                    :loading-file="loadingFile || ''"
                    :busy="gitBusy"
                    @open="openDiff"
                    @add="doGitAdd"
                    @update:included="commitPaths = $event"
                  />
                </div>
              </div>
              <div class="pv-card pv-empty-changes" v-else>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="opacity:.3"><polyline points="20 6 9 17 4 12"/></svg>
                <span>Working tree clean</span>
              </div>

              <!-- Commit panel -->
              <div class="pv-card pv-commit-card">
                <div class="pv-card-title">Commit</div>
                <div v-if="generating" class="pv-generating-wrap">
                  <span class="pv-generating-text">Generating…</span>
                </div>
                <textarea
                  v-else
                  class="pv-commit-input"
                  placeholder="Commit message…"
                  v-model="commitMessage"
                  rows="5"
                ></textarea>
                <!-- Untracked files are not committed — see git-staging.js.
                     Said out loud, because "it did not commit my new file" is
                     the mirror of the bug this fixed: the commit is exactly the
                     list of changes, and what is outside it must be visible. -->
                <div v-if="untrackedFiles.length" class="sbx-untracked" :title="untrackedFiles.join('\n')">
                  <SbIcon name="circle-dot" :size="11" tone="muted" />
                  {{ untrackedFiles.length }} untracked file{{ untrackedFiles.length === 1 ? '' : 's' }} not committed
                </div>
                <div class="pv-git-user" v-if="gitUser.name || gitUser.email">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
                  <span class="pv-git-user-name">{{ gitUser.name }}</span>
                  <span class="pv-git-user-email" v-if="gitUser.email">&lt;{{ gitUser.email }}&gt;</span>
                </div>
                <div class="pv-gen-row">
                  <svg class="pv-gen-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>
                  <span class="pv-gen-label">Generate with Claude:</span>
                  <button class="pv-gen-style-btn" @click="generateCommitMsg('short')" :disabled="gitBusy || generating" title="One-sentence commit message">short</button>
                  <button class="pv-gen-style-btn" @click="generateCommitMsg('descriptive')" :disabled="gitBusy || generating" title="Title + bullet list of key changes">detailed</button>
                </div>
                <div class="pv-commit-actions">
                  <button class="pv-action-btn" @click="doCommit" :disabled="gitBusy || !commitMessage.trim() || !commitPaths.length">
                    Commit{{ partialCommit ? ` (${commitPaths.length})` : '' }}
                  </button>
                </div>
              </div>
            </div>

            <!-- Right: containers + sessions -->
            <div class="pv-col-right">
              <div class="pv-card" v-if="detail.containers.length">
                <div class="pv-card-title">Docker Compose</div>
                <div class="pv-container-list">
                  <div v-for="c in detail.containers" :key="c.name" class="pv-container-row" :class="{ running: c.state.includes('running') }">
                    <span class="pv-container-dot"></span>
                    <span class="pv-container-name">{{ c.name }}</span>
                    <span class="pv-container-state">{{ c.status || c.state }}</span>
                    <span v-if="c.ports" class="pv-container-ports">{{ c.ports }}</span>
                  </div>
                </div>
              </div>

              <!-- A shortlist only; the Sessions tab is where they are worked
                   with, so this one just points at it. -->
              <div class="pv-card" v-if="projectSessions.length">
                <div class="pv-card-title">
                  <span>Recent sessions</span>
                  <button type="button" class="pv-card-link" @click="activeTab = 'sessions'">See all</button>
                </div>
                <div class="pv-session-list">
                  <div
                    v-for="s in projectSessions.slice(0, 5)"
                    :key="s.sessionId"
                    class="pv-session-row"
                    @click="openSessionFull(s)"
                  >
                    <div class="pv-session-name">{{ sessionTitle(s) }}</div>
                    <div class="pv-session-date">{{ fmtDate(s.modified) }}</div>
                  </div>
                </div>
              </div>

              <div class="pv-card pv-avatar-card" v-if="mrLink?.type === 'gitlab'">
                <div class="pv-card-title">Avatar</div>
                <div class="pv-avatar-preview">
                  <img v-if="avatarDataUrl" class="pv-avatar-preview-img" :src="avatarDataUrl" :alt="projectName">
                  <span v-else class="pv-avatar pv-avatar--large" :style="{ background: avatar.color }">{{ avatar.initials }}</span>
                </div>
                <SbButton @click="updateAvatar" :disabled="avatarLoading">
                  {{ avatarLoading ? 'Updating…' : 'Update Avatar' }}
                </SbButton>
              </div>
            </div>
          </div>
        </template>

        <!-- ── COMMITS TAB ───────────────────────────────────────── -->
        <template v-else-if="activeTab === 'commits' && detail">

          <!-- Push destination panel -->
          <div class="pv-push-panel">
            <div class="pv-push-panel-row">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
              <span class="pv-push-panel-label">Remote</span>
              <span class="pv-push-panel-val" v-if="detail.upstream">{{ detail.upstream }}</span>
              <!-- Not "no upstream set", which reads as a problem: pushing sets
                   one. Name where it will go. See git-push-target.js. -->
              <span class="pv-push-panel-val" v-else-if="push.willSetUpstream">{{ push.label }} <span class="pv-push-panel-val--muted">(will be created)</span></span>
              <span class="pv-push-panel-val pv-push-panel-val--muted" v-else>{{ push.reason }}</span>
              <span class="pv-push-panel-url" v-if="detail.remoteUrl" :title="detail.remoteUrl">{{ detail.remoteUrl }}</span>
            </div>
            <div class="pv-push-panel-row" v-if="detail.tags && detail.tags.length">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>
              <span class="pv-push-panel-label">Tags</span>
              <div class="pv-push-panel-tags">
                <span v-for="tag in detail.tags" :key="tag" class="pv-push-tag">{{ tag }}</span>
              </div>
            </div>
            <div class="pv-push-panel-row pv-push-panel-row--mr" v-if="mrLink">
              <!-- GitLab icon -->
              <svg v-if="mrLink.type === 'gitlab'" width="12" height="12" viewBox="0 0 380 380" fill="currentColor" style="color:#fc6d26;flex-shrink:0"><path d="M190 340.1L254.5 143H125.5L190 340.1z"/><path d="M190 340.1L125.5 143H28.6L190 340.1z" opacity=".7"/><path d="M28.6 143L9.4 201.8a13.3 13.3 0 0 0 4.8 14.9L190 340.1 28.6 143z" opacity=".4"/><path d="M28.6 143h96.9L83.9 16.6c-1.8-5.5-9.4-5.5-11.2 0L28.6 143z"/><path d="M190 340.1L254.5 143h96.9L190 340.1z" opacity=".7"/><path d="M351.4 143l19.2 58.8a13.3 13.3 0 0 1-4.8 14.9L190 340.1 351.4 143z" opacity=".4"/><path d="M351.4 143h-96.9l41.6-126.4c1.8-5.5 9.4-5.5 11.2 0L351.4 143z"/></svg>
              <!-- GitHub icon -->
              <svg v-else-if="mrLink.type === 'github'" width="12" height="12" viewBox="0 0 24 24" fill="currentColor" style="color:#e6edf3;flex-shrink:0"><path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2z"/></svg>
              <span class="pv-push-panel-label">{{ mrLink.label }}</span>
              <div class="pv-mr-links">
                <a class="pv-mr-link" :href="mrLink.listUrl" @click.prevent="openExternal(mrLink.listUrl)">Open list</a>
              </div>
            </div>
            <div class="pv-push-panel-actions">
              <button class="pv-action-btn pv-push-btn" @click="confirmPush = true" :disabled="gitBusy || !push.canPush" :title="push.reason || `Push to ${push.label}`">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>
                Push{{ unpushedCount ? ` (${unpushedCount})` : '' }}
              </button>
            </div>
          </div>

          <!-- Unpushed commits panel -->
          <template v-if="unpushedCommits.length">
            <div class="pv-commit-panel">
              <div class="pv-commits-section-label pv-commits-section-label--unpushed">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>
                {{ unpushedCommits.length }} unpushed commit{{ unpushedCommits.length > 1 ? 's' : '' }}
              </div>
              <div class="pv-commit-panel-meta">
                <span class="pv-commit-panel-stat">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="7.76" y2="7.76"/><line x1="16.24" y1="16.24" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/></svg>
                  {{ unpushedCommits[0]?.author }}
                </span>
                <span class="pv-commit-panel-stat">{{ unpushedCommits[unpushedCommits.length - 1]?.date }} – {{ unpushedCommits[0]?.date }}</span>
              </div>
              <div class="pv-commit-list-full pv-commit-list-full--unpushed">
                <div v-for="c in unpushedCommits" :key="c.hash" class="pv-commit-item">
                  <span class="pv-commit-hash">{{ c.hash }}</span>
                  <span class="pv-commit-msg">{{ c.message }}</span>
                  <span class="pv-commit-author">{{ c.author }}</span>
                  <span class="pv-commit-date">{{ c.date }}</span>
                </div>
              </div>
            </div>
          </template>

          <!-- History -->
          <div class="pv-card">
            <div class="pv-card-title">
              <span>History</span>
              <span v-if="detail.commits.length" class="pv-count-badge">{{ detail.commits.length }}</span>
            </div>
            <div class="pv-commit-list-full">
              <div v-for="c in detail.commits" :key="c.hash" class="pv-commit-item">
                <span class="pv-commit-hash">{{ c.hash }}</span>
                <span class="pv-commit-msg">{{ c.message }}</span>
                <span class="pv-commit-author">{{ c.author }}</span>
                <span class="pv-commit-date">{{ c.date }}</span>
              </div>
              <div v-if="!detail.commits.length" class="pv-empty">No commits found.</div>
            </div>
          </div>
        </template>

        <!-- ── FILES TAB ─────────────────────────────────────────── -->
        <template v-else-if="activeTab === 'files'">
          <div class="pv-card pv-files-layout">
            <div class="pv-tree-panel">
              <div class="pv-tree-search">
                <input v-model="treeSearch" class="pv-tree-search-input" placeholder="Filter files…" />
              </div>
              <div class="pv-tree-scroll">
                <div v-if="treeLoading" class="pv-loading">Loading…</div>
                <FileTreeNode
                  v-else
                  v-for="node in filteredTree"
                  :key="node.path"
                  :node="node"
                  :search="treeSearch"
                  @open="openFileFromTree"
                />
              </div>
            </div>
          </div>
        </template>

        <!-- ── SESSIONS TAB ──────────────────────────────────────── -->
        <!-- The board's cards, four to a row: same component, same menu, same
             freshness fade. Single click selects, double click hands the
             session over to the Sessions tab full height. -->
        <template v-else-if="activeTab === 'sessions'">
          <template v-for="group in sessionGroups" :key="group.id">
            <div v-if="group.sessions.length" class="pv-card pv-sessions-card">
              <div class="pv-card-title">
                <span>{{ group.label }}</span>
                <span class="pv-count-badge">{{ group.sessions.length }}</span>
              </div>
              <div class="pv-session-grid">
                <SessionCard
                  v-for="s in group.sessions"
                  :key="s.sessionId"
                  :session="s"
                  :highlight-fresh="store.highlightFresh"
                  :selected="s.sessionId === selectedSessionId"
                  @preview="selectedSessionId = $event.sessionId"
                  @open="openSessionFull"
                />
              </div>
            </div>
          </template>
          <div v-if="!sessionGroups.some(g => g.sessions.length)" class="pv-card pv-empty-changes">
            No sessions in this project yet.
          </div>
        </template>

        <!-- ── AGENT FILES TAB ───────────────────────────────────── -->
        <!-- What the CLI reads before it does anything here: this project's
             CLAUDE.md, its .claude/ commands and memory, plus the global files
             that apply to every project. -->
        <template v-else-if="activeTab === 'agents'">
          <div v-if="agentsLoading" class="pv-loading">Loading…</div>
          <template v-else>
            <div v-for="group in agentGroups" :key="group.id" class="pv-card">
              <div class="pv-card-title">
                <span>{{ group.label }}</span>
                <span class="pv-count-badge">{{ group.files.length }}</span>
              </div>
              <div class="pv-file-list">
                <div
                  v-for="f in group.files"
                  :key="f.filePath"
                  class="pv-file-row pv-file-row--clickable pv-file-row--agent"
                  :title="f.filePath"
                  @click="openAgentFile(f)"
                >
                  <SbIcon :name="isSchedule(f) ? 'calendar-days' : 'notebook-pen'" :size="13" tone="muted" />
                  <span class="pv-file-name">{{ f.filename }}</span>
                  <span class="pv-agent-path">{{ f.displayPath }}</span>
                  <span class="pv-agent-date">{{ fmtDate(f.modified) }}</span>
                  <!-- A scheduled task is the one agent file you do something
                       with rather than read. -->
                  <button
                    v-if="isSchedule(f)"
                    class="schedule-play-btn"
                    :class="{ running: runningSchedule === f.filePath, done: doneSchedule === f.filePath }"
                    data-tooltip="Run now"
                    aria-label="Run now"
                    @click.stop="runSchedule(f)"
                  >
                    <SbIcon :name="runningSchedule === f.filePath ? 'refresh-cw' : (doneSchedule === f.filePath ? 'check' : 'play')" :size="11" tone="muted" />
                  </button>
                </div>
              </div>
            </div>
            <div v-if="!agentGroups.length" class="pv-card pv-empty-changes">
              No agent files for this project.
            </div>
          </template>
        </template>

        <!-- ── LINKS TAB ─────────────────────────────────────────────
             The tasks and requests of the tree picked in the tab row: what a
             session's side panel shows, without a session open. -->
        <template v-else-if="activeTab === 'links'">
          <WorkLinks v-if="viewedTree" class="pv-links" :project-path="viewedPath" />
          <div v-else class="pv-empty">Links are kept with a git branch, and this folder is not a git repository.</div>
        </template>

        <!-- ── STATS TAB ─────────────────────────────────────────────
             Tokens and plan-limit share of this project alone, worktrees
             included — the same view the account page has, pinned to it. -->
        <template v-else-if="activeTab === 'stats'">
          <UsageStats :project-path="project.projectPath" />
        </template>

        <!-- ── README TAB ────────────────────────────────────────── -->
        <template v-else-if="activeTab === 'readme'">
          <div v-if="readmeHtml" class="pv-card pv-readme" v-html="readmeHtml"></div>
          <div v-else class="pv-loading">Loading…</div>
        </template>

        <!-- ── TERMINAL TAB ──────────────────────────────────────────
             A scratch shell in the project's own directory: run the command,
             read the output, move on. Not a session — it never reaches the
             sidebar, the board or the transcript folder, and it dies with the
             page. v-show, not v-if: xterm is bound to this host element, and
             tearing it down on a tab switch would kill a command mid-run. -->
        <div v-show="activeTab === 'terminal'" class="pv-term">
          <div class="pv-term__bar">
            <SbIcon name="terminal" :size="12" tone="muted" />
            <span class="pv-term__cwd" :title="viewedPath">{{ viewedPath }}</span>
            <span v-if="termExited" class="pv-term__state">exited</span>
            <span class="pv-term__spacer"></span>
            <button type="button" class="pv-term__btn" @click="clearTerm">Clear</button>
            <button type="button" class="pv-term__btn" @click="restartTerm">
              {{ termExited ? 'Start' : 'Restart' }}
            </button>
          </div>
          <div ref="termHostRef" class="pv-term__host" @mousedown="focusTerm"></div>
        </div>

      </div>

      <!-- ── Agent file pane ───────────────────────────────────────────
           A layer under the tab body rather than a full-screen overlay: the
           list stays on screen, so closing the pane is the way back and the
           next file is one click away. The editor is the app's own file
           viewer — same toolbar, same wrap/preview/goto-line/save, same
           reload-on-disk-change — not a second one that looks like it. -->
      <div v-if="agentFile" class="pv-bottom" :style="{ height: agentPaneHeight + 'px' }">
        <div
          class="pv-bottom__splitter"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize the file pane"
          @mousedown.prevent="startAgentResize"
        ></div>
        <ViewerContentApp
          ref="agentViewerRef"
          language="markdown"
          storage-key="markdownPreviewMode"
          :show-copy-path="true"
          :show-copy-content="true"
          :on-save="saveAgentFile"
          :on-close="closeAgentFile"
        />
      </div>
    </template>

    <!-- ── Push confirmation dialog ──────────────────────────────── -->
    <div v-if="confirmPush" class="pv-dialog-overlay" @click.self="confirmPush = false">
      <div class="pv-dialog">
        <div class="pv-dialog-title">Push to remote?</div>
        <div class="pv-dialog-body">This will push the current branch to origin. Are you sure?</div>
        <div class="pv-dialog-actions">
          <button class="pv-dialog-cancel" @click="confirmPush = false">Cancel</button>
          <button class="pv-action-btn pv-push-btn" @click="doPush">Push</button>
        </div>
      </div>
    </div>

    <!-- ── Create branch dialog ───────────────────────────────────── -->
    <div v-if="showCreateTree" class="pv-dialog-overlay" @click.self="showCreateTree = false">
      <form class="pv-dialog" @submit.prevent="doCreateTree">
        <div class="pv-dialog-title">New working tree</div>
        <div class="pv-dialog-body">
          <input
            v-model="newTreeBranch"
            class="pv-dialog-input"
            placeholder="Branch — an existing one, or a new name"
            @keydown.escape="showCreateTree = false"
            autofocus
          />
          <div class="pv-dialog-option">A folder next to the project, with that branch checked out. Work in it leaves this one alone.</div>
        </div>
        <div class="pv-dialog-actions">
          <SbButton variant="ghost" type="button" @click="showCreateTree = false">Cancel</SbButton>
          <SbButton variant="primary" type="submit" :disabled="!newTreeBranch.trim() || gitBusy">Create</SbButton>
        </div>
      </form>
    </div>

    <div v-if="showCreateBranch" class="pv-dialog-overlay" @click.self="showCreateBranch = false">
      <div class="pv-dialog">
        <div class="pv-dialog-title">Create branch</div>
        <div class="pv-dialog-body">
          <input
            class="pv-dialog-input"
            v-model="newBranchName"
            placeholder="Branch name"
            @keydown.enter="doCreateBranch"
            @keydown.escape="showCreateBranch = false"
            autofocus
          />
          <div class="pv-dialog-option">
            <SbSwitch v-model="checkoutBranch" />
            <span>Checkout branch</span>
          </div>
        </div>
        <div class="pv-dialog-actions">
          <SbButton variant="ghost" @click="showCreateBranch = false">Cancel</SbButton>
          <SbButton variant="primary" :disabled="!newBranchName.trim()" @click="doCreateBranch">Create</SbButton>
        </div>
      </div>
    </div>

  </div>
</template>

<script setup>
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue';
import { store } from '../store.js';
import FileTreeNode from './FileTreeNode.vue';
import FilterTabs from './FilterTabs.vue';
import SbButton from './SbButton.vue';
import { pushTarget } from '../git-push-target.js';
import SbSwitch from './SbSwitch.vue';
import SbIcon from './SbIcon.vue';
import PushLinkNotice from './PushLinkNotice.vue';
import ChangeTree from './ChangeTree.vue';
import { withoutNoise, countNoise } from '../git-noise.js';
import { useExternalEditor } from '../external-editor.js';
import EditorPicker from './EditorPicker.vue';
import { DIFF_MODES, diffMode, setDiffMode, createDiffView } from '../diff-mode.js';
import TreePicker from './TreePicker.vue';
import { splitTrees, treeName, treeTitle } from '../worktrees.js';
import ProjectAvatar from './ProjectAvatar.vue';
import ViewerContentApp from './ViewerContentApp.vue';
import SessionCard from './SessionCard.vue';
import UsageStats from './UsageStats.vue';
import WorkLinks from './WorkLinks.vue';
import { workRows } from '../../../work-links.js';
// Aliased: this file already has a `sessionTitle` of its own in the template.
import { sessionTitle as titleOfSession } from '../session-title.js';

const TABS = computed(() => [
  { id: 'overview', label: 'Overview' },
  { id: 'commits', label: unpushedCount.value ? `Commits (${unpushedCount.value})` : 'Commits' },
  { id: 'files', label: 'Files' },
  { id: 'sessions', label: liveSessions.value.length ? `Sessions (${liveSessions.value.length})` : 'Sessions' },
  { id: 'links', label: linkCount.value ? `Links (${linkCount.value})` : 'Links' },
  { id: 'stats', label: 'Stats' },
  { id: 'agents', label: 'Agent files' },
  { id: 'terminal', label: 'Terminal' },
  ...(detail.value?.readmePath ? [{ id: 'readme', label: 'README' }] : []),
]);

const props = defineProps({ callbacks: { type: Object, required: true } });

const project = ref(null);
/** The repository's trees, the main one first — kept by the lists, see worktrees.js. */
const worktrees = computed(() => {
  const main = project.value?.projectPath;
  const all = store.allProjects || [];
  const own = all.find(p => p.projectPath === main);
  return own ? [own, ...(splitTrees(all).linked.get(main) || []).filter(t => !t.tree?.gone)] : [];
});
/** branch → the other tree it is checked out in */
const takenBranches = computed(() => Object.fromEntries(worktrees.value
  .filter(t => t.projectPath !== viewedPath.value && t.tree?.branch)
  .map(t => [t.tree.branch, treeName(t)])));
const viewedPath = ref('');
/** The tree on screen as git has it; null outside a repository. */
const viewedTree = computed(() => worktrees.value.find(t => t.projectPath === viewedPath.value)?.tree || null);
const linkCount = computed(() => (viewedTree.value
  ? workRows(viewedTree.value, { base: store.taskBaseUrl, gitlab: store.gitlabBaseUrl }).length : 0));
const detail = ref(null);
const loading = ref(false);
const activeTab = ref('overview');
watch(activeTab, (tab) => props.callbacks.onTabChange?.(tab));

// Incremented each time open() is called so the watcher fires
// even when the same project path is re-opened (net-zero ref change
// would otherwise suppress the Vue watcher).
const _openCount = ref(0);

// Git actions
const branches = ref([]);
const remoteBranches = ref([]);
const gitBusy = ref(false);
const gitMessage = ref('');
// The merge/pull request the forge offered on the last push — see
// git-push-links.js. Outlives gitMessage on purpose: it is there to be clicked.
const pushLink = ref(null);
const gitError = ref(false);
const commitMessage = ref('');
const generating = ref(false);
const confirmPush = ref(false);

// Create branch dialog
const showCreateBranch = ref(false);
const newBranchName = ref('');
const checkoutBranch = ref(true);
const showCreateTree = ref(false);
const newTreeBranch = ref('');

// Avatar
const avatarDataUrl = ref(null);
const avatarLoading = ref(false);

// README
const readmeHtml = ref('');

// Changed files
const loadingFile = ref(null);

// Diff / file overlay
const activeDiff = ref(null);
const activeFile = ref(null);
const fileContent = ref('');
const fileModified = ref(false);
const fileSaving = ref(false);
const diffContainerRef = ref(null);
let editorView = null;

// File tree
const fileTree = ref([]);
const treeLoading = ref(false);
const treeSearch = ref('');

// Sessions. The cards read whole session objects out of the store — the same
// ones the sidebar and the board draw — rather than the flattened
// { id, name, updatedAt } shape get-project-sessions returns, which carries
// none of the context, churn or file counts a card shows.
const selectedSessionId = ref(null);

// Everything this project (or the worktree being viewed) has, newest first.
// store.allProjects, not store.projects: the sidebar's filter tab drops
// archived sessions from the latter, and this page shows them in their own
// group regardless of what the sidebar is filtered to.
const projectSessions = computed(() => {
  const path = viewedPath.value || project.value?.projectPath;
  if (!path) return [];
  const proj = store.allProjects.find(p => p.projectPath === path);
  return [...(proj?.sessions || [])]
    .sort((a, b) => new Date(b.modified || 0) - new Date(a.modified || 0));
});

const liveSessions = computed(() =>
  projectSessions.value.filter(s => store.activePtyIds.has(s.sessionId))
);

// How many of each the tab is willing to draw. Recent is a worklist and can
// run long; archived is a shelf you glance at, so it stops at eight.
const RECENT_LIMIT = 12;
const ARCHIVED_LIMIT = 8;

const sessionGroups = computed(() => {
  const live = new Set(liveSessions.value.map(s => s.sessionId));
  const rest = projectSessions.value.filter(s => !live.has(s.sessionId));
  return [
    { id: 'active', label: 'Active', sessions: liveSessions.value },
    {
      id: 'recent',
      label: 'Recent',
      sessions: rest.filter(s => !s.archived).slice(0, RECENT_LIMIT),
    },
    {
      id: 'archived',
      label: 'Archived',
      sessions: rest.filter(s => s.archived).slice(0, ARCHIVED_LIMIT),
    },
  ];
});

// Agent files — this project's, plus the global ones that apply to it.
const agentData = ref(null);
const agentsLoading = ref(false);

const agentGroups = computed(() => {
  const data = agentData.value;
  if (!data) return [];
  const path = project.value?.projectPath;
  const own = data.projects?.find(p => p.projectPath === path);
  const groups = [];
  if (own?.files?.length) groups.push({ id: 'project', label: 'This project', files: own.files });
  if (data.global?.files?.length) groups.push({ id: 'global', label: 'Global', files: data.global.files });
  return groups;
});

// Git user identity
const gitUser = ref({ name: '', email: '' });

// ── Computed ──────────────────────────────────────────────────────
const avatar = computed(() =>
  project.value && window.getProjectAvatar
    ? window.getProjectAvatar(project.value.projectPath)
    : { initials: '?', color: '#666' }
);
const projectName = computed(() =>
  project.value?.projectPath.split('/').filter(Boolean).pop() || ''
);
const changedFiles = computed(() => detail.value?.changedFiles || []);
// .DS_Store and its friends never reach the list. They are not a decision
// anybody makes — see git-noise.js — and a row that is shown only to be
// struck through is worse than either showing it or not.
const untrackedFiles = computed(() => withoutNoise(detail.value?.untrackedFiles || []));
const hiddenNoise = computed(() => countNoise(detail.value?.untrackedFiles || []));
// What the tree's checkboxes currently include — see ChangeTree.vue.
const commitPaths = ref([]);
const partialCommit = computed(() => commitPaths.value.length !== changedFiles.value.length);
const unpushedCommits = computed(() => detail.value?.unpushedCommits || []);
// Same answer the side panel uses, so the two can never disagree.
const push = computed(() => pushTarget(detail.value));
const unpushedCount = computed(() => unpushedCommits.value.length);
const currentFileIndex = computed(() =>
  changedFiles.value.findIndex(f => f.file === activeDiff.value?.filePath)
);
const overlayTitle = computed(() => {
  if (activeDiff.value) return basename(activeDiff.value.filePath);
  if (activeFile.value) return basename(activeFile.value);
  return '';
});
const overlayPath = computed(() => activeDiff.value?.filePath || activeFile.value || '');

const filteredTree = computed(() => {
  if (!treeSearch.value) return fileTree.value;
  return filterTree(fileTree.value, treeSearch.value.toLowerCase());
});

const mrLink = computed(() => {
  const url = detail.value?.remoteUrl;
  const branch = detail.value?.branch;
  if (!url) return null;
  // Normalise SSH → HTTPS: git@host:path.git → https://host/path
  let base = url.trim();
  const ssh = base.match(/^git@([^:]+):(.+?)(?:\.git)?$/);
  if (ssh) base = `https://${ssh[1]}/${ssh[2]}`;
  else base = base.replace(/\.git$/, '');
  if (base.includes('github.com')) {
    return { type: 'github', label: 'Pull Requests', listUrl: `${base}/pulls` };
  }
  if (base.includes('gitlab')) {
    return { type: 'gitlab', label: 'Merge Requests', listUrl: `${base}/-/merge_requests` };
  }
  return null;
});

// ── Utils ─────────────────────────────────────────────────────────
function basename(p) { return p ? p.replace(/\\/g, '/').split('/').pop() || p : ''; }
function fmtDate(t) {
  if (!t) return '';
  try { return window.formatDate ? window.formatDate(new Date(t)) : new Date(t).toLocaleDateString(); } catch { return ''; }
}

function fileStatus(f) {
  if (!f.added && f.deleted) return 'deleted';
  if (f.added && !f.deleted) return 'added';
  return 'modified';
}
function fileStatusChar(f) {
  if (!f.added && f.deleted) return 'D';
  if (f.added && !f.deleted) return 'A';
  return 'M';
}

function filterTree(nodes, q) {
  const result = [];
  for (const n of nodes) {
    if (n.isDir) {
      const children = filterTree(n.children || [], q);
      if (children.length) result.push({ ...n, children, _expanded: true });
    } else if (n.name.toLowerCase().includes(q)) {
      result.push(n);
    }
  }
  return result;
}

// ── Data loading ──────────────────────────────────────────────────
watch([viewedPath, _openCount], async ([p]) => {
  if (!p) return;
  activeDiff.value = null;
  activeFile.value = null;
  commitMessage.value = '';
  avatarDataUrl.value = null;
  readmeHtml.value = '';
  if (activeTab.value === 'readme') activeTab.value = 'overview';
  // Opening a second project while Agent files is already the open tab does
  // not change activeTab, so the tab watcher never fires — reload here or the
  // list stays on the project you just left (or, after close(), stays empty).
  if (activeTab.value === 'agents') loadAgentFiles();
  loadAvatar();
  // Show stale cache immediately — no blank flash
  const cached = await window.api.getProjectGitCache(p).catch(() => null);
  if (cached) {
    detail.value = cached;
    loading.value = false;
  } else {
    detail.value = null;
    loading.value = true;
  }
  // Sessions are not fetched here — they come straight off the store, which
  // app.js already keeps current for the sidebar and the board.
  const rootPath = project.value?.projectPath;
  const [det, br, userInfo] = await Promise.all([
    window.api.getProjectDetail(p).catch(() => null),
    window.api.gitBranches(p).catch(() => null),
    window.api.getGitUserInfo(p).catch(() => null),
  ]);
  detail.value = det || detail.value;
  if (det) _pushProjectInfo(p, det);
  branches.value = br?.ok ? br.branches : [];
  remoteBranches.value = br?.ok ? (br.remotes || []) : [];
  if (userInfo?.ok) gitUser.value = { name: userInfo.name, email: userInfo.email };
  loading.value = false;
});

watch(activeTab, async (tab) => {
  if (tab === 'files' && !fileTree.value.length && viewedPath.value) {
    treeLoading.value = true;
    const res = await window.api.getFileTree(viewedPath.value).catch(() => null);
    if (res?.ok) fileTree.value = res.tree;
    treeLoading.value = false;
  }
  if (tab === 'readme' && !readmeHtml.value && detail.value?.readmePath) {
    const res = await window.api.readFileForPanel(detail.value.readmePath).catch(() => null);
    const content = res?.ok ? res.content : '';
    readmeHtml.value = content && window.marked ? window.marked.parse(content) : content;
  }
  // get-memories walks every project folder, so it runs when the tab is asked
  // for and not before.
  if (tab === 'agents' && !agentData.value) loadAgentFiles();
  if (tab === 'terminal') openTerm();
});

// ── Terminal tab ──────────────────────────────────────────────────
// A scratch shell in the project directory, for the errand that is not worth
// a session: run it, read it, leave. terminal-manager.js owns the xterm and
// the PTY; this only says which project and when. The shell keeps running
// while you look at another tab — a build does not deserve to die because you
// checked the diff — and is killed when the page closes or changes project.
const TERM_SLOT = 'project';
const termHostRef = ref(null);
const termExited = ref(false);
let termPath = '';

async function openTerm({ force = false } = {}) {
  const path = viewedPath.value;
  if (!path) return;
  if (!force && termPath === path) {
    // Already running for this project: it was only hidden, so refit and hand
    // the keyboard back.
    window.fitPanelTerminal?.(TERM_SLOT);
    window.focusPanelTerminal?.(TERM_SLOT);
    return;
  }
  await nextTick();
  const host = termHostRef.value;
  if (!host) return;
  host.replaceChildren();
  termExited.value = false;
  termPath = path;
  await window.createPanelTerminal?.(host, path, {
    slot: TERM_SLOT,
    onExit: () => { termExited.value = true; },
  });
  window.focusPanelTerminal?.(TERM_SLOT);
}

function closeTerm() {
  window.destroyPanelTerminal?.(TERM_SLOT);
  termPath = '';
  termExited.value = false;
}

function restartTerm() {
  return openTerm({ force: true });
}

function clearTerm() {
  window.clearPanelTerminal?.(TERM_SLOT);
  window.focusPanelTerminal?.(TERM_SLOT);
}

function focusTerm() {
  window.focusPanelTerminal?.(TERM_SLOT);
}

// A shell belongs to the directory it was started in. Following a worktree
// switch silently would leave you typing into the wrong tree.
watch(viewedPath, (path) => {
  if (!termPath) return;
  if (path && activeTab.value === 'terminal') openTerm({ force: true });
  else closeTerm();
});

onUnmounted(closeTerm);

// Scheduled tasks are agent files too — schedule-runner.js reads them from the
// same directories. Running one on demand used to live in the Agent Files tab;
// it moved here with the rest of the list.
const runningSchedule = ref(null);
const doneSchedule = ref(null);

function isSchedule(file) { return file.filename.startsWith('schedule-'); }

async function runSchedule(file) {
  runningSchedule.value = file.filePath;
  const result = await window.api.runScheduleNow(file.filePath).catch(() => null);
  runningSchedule.value = null;
  if (result && !result.ok) { showGitMsg(result.error || 'Schedule run failed', true); return; }
  doneSchedule.value = file.filePath;
  setTimeout(() => { doneSchedule.value = null; }, 2000);
}

async function loadAgentFiles() {
  if (agentsLoading.value) return;
  agentsLoading.value = true;
  try {
    agentData.value = await window.api.getMemories().catch(() => null);
  } finally {
    agentsLoading.value = false;
  }
}

// ── Agent file pane ───────────────────────────────────────────────
// ViewerContentApp is the app's file editor — toolbar, wrap toggle, markdown
// preview, go-to-line, save and reload-on-disk-change. It is mounted here
// rather than in the main area so opening a file does not navigate the whole
// page away from the project.
const agentFile = ref(null);
const agentViewerRef = ref(null);
const agentPaneHeight = ref(Number(localStorage.getItem('pvAgentPaneHeight')) || 380);

async function openAgentFile(file) {
  const res = await window.api.readFileForPanel(file.filePath).catch(() => null);
  if (!res?.ok) { showGitMsg(res?.error || `Could not read ${file.filename}`, true); return; }
  const wasOpen = !!agentFile.value;
  agentFile.value = file;
  // The pane mounts on the first open; on later ones the viewer is already
  // there and just swaps documents.
  if (!wasOpen) await nextTick();
  agentViewerRef.value?.open(file.filename, file.filePath, res.content);
}

function closeAgentFile() {
  agentViewerRef.value?.destroy();
  agentFile.value = null;
}

// The pane belongs to the Agent files tab; leaving it takes the pane with it.
watch(activeTab, (tab) => { if (tab !== 'agents' && agentFile.value) closeAgentFile(); });

// Passed to the viewer, which owns the save button and its flash.
async function saveAgentFile(filePath, content) {
  const res = await window.api.saveFileForPanel(filePath, content).catch(() => null);
  if (res?.ok === false) showGitMsg(res.error || 'Save failed', true);
  return res;
}

// Drag the seam. Same shape as the board's split: clamp so neither the list
// above nor the editor below can be squeezed out of existence.
function startAgentResize(event) {
  const root = event.currentTarget.closest('.pv-root');
  if (!root) return;
  const startY = event.clientY;
  const startHeight = agentPaneHeight.value;
  const maxHeight = root.getBoundingClientRect().height - 220;
  let frame = null;

  function onMove(e) {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      const next = startHeight - (e.clientY - startY);
      agentPaneHeight.value = Math.min(Math.max(next, 160), Math.max(160, maxHeight));
    });
  }
  function onUp() {
    if (frame) cancelAnimationFrame(frame);
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.body.style.userSelect = '';
    localStorage.setItem('pvAgentPaneHeight', String(agentPaneHeight.value));
  }
  document.body.style.userSelect = 'none';
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

// ── Diff overlay ──────────────────────────────────────────────────
watch([activeDiff, activeFile, diffMode], async ([diff, file], [, oldFile]) => {
  // The mode is the diff's: a file open for editing is not rebuilt over it.
  if (!diff && file && file === oldFile) return;
  if (editorView) {
    try { typeof editorView.destroy === 'function' ? editorView.destroy() : editorView.a?.destroy(); } catch {}
    editorView = null;
  }
  if (!diff && !file) return;
  await nextTick();
  const el = diffContainerRef.value;
  if (!el) return;
  el.innerHTML = '';
  if (diff) {
    editorView = createDiffView(el, diff);
  } else if (file) {
    editorView = window.createEditableViewer?.(el, fileContent.value, file);
    if (editorView) {
      editorView.dom?.addEventListener('input', () => { fileModified.value = true; });
    }
  }
});

const external = useExternalEditor(viewedPath);

/** A click on a changed file: the chosen editor, or the diff here. */
async function openDiff(filePath) {
  if (!external.editor) { await showDiff(filePath); return; }
  if (loadingFile.value) return;
  loadingFile.value = filePath;
  try {
    const error = await external.open(filePath);
    if (error) showGitMsg(error, true);
  } finally { loadingFile.value = null; }
}

/** Here, whatever is chosen — stepping through files stays in the open view. */
async function showDiff(filePath) {
  if (loadingFile.value) return;
  loadingFile.value = filePath;
  try {
    const result = await window.api.getFileDiff(viewedPath.value, filePath);
    if (!result?.ok) { showGitMsg(result?.error || 'Could not read that file', true); return; }
    activeFile.value = null;
    activeDiff.value = { filePath, oldContent: result.oldContent, newContent: result.newContent };
  } finally { loadingFile.value = null; }
}

async function openFileFromTree(path) {
  const fullPath = `${viewedPath.value}/${path}`;
  const res = await window.api.readFileForPanel(fullPath).catch(() => null);
  if (!res?.ok) return;
  fileContent.value = res.content;
  fileModified.value = false;
  activeDiff.value = null;
  activeFile.value = fullPath;
}

async function saveFile() {
  if (!activeFile.value || !editorView) return;
  fileSaving.value = true;
  const content = editorView.state?.doc?.toString?.() ?? fileContent.value;
  await window.api.saveFileForPanel(activeFile.value, content).catch(() => {});
  fileModified.value = false;
  fileSaving.value = false;
}

function closeOverlay() {
  activeDiff.value = null;
  activeFile.value = null;
}
function prevFile() {
  const i = currentFileIndex.value;
  if (i > 0) showDiff(changedFiles.value[i - 1].file);
}
function nextFile() {
  const i = currentFileIndex.value;
  if (i < changedFiles.value.length - 1) showDiff(changedFiles.value[i + 1].file);
}

// ── Git actions ───────────────────────────────────────────────────
function showGitMsg(msg, isError = false, ms = 4000) {
  gitMessage.value = msg; gitError.value = isError;
  setTimeout(() => { gitMessage.value = ''; gitError.value = false; }, ms);
}

async function switchBranch(branch) {
  if (branch === detail.value?.branch) return;
  gitBusy.value = true;
  const res = await window.api.gitCheckout(viewedPath.value, branch);
  gitBusy.value = false;
  if (res.ok) { showGitMsg(`Switched to ${branch}`); await reload(); }
  else showGitMsg(res.error || 'Checkout failed', true);
}

async function doFetch() {
  gitBusy.value = true;
  showGitMsg('Fetching…');
  const res = await window.api.gitFetch(viewedPath.value);
  gitBusy.value = false;
  if (res.ok) { showGitMsg('Fetched'); const br = await window.api.gitBranches(viewedPath.value); if (br?.ok) { branches.value = br.branches; remoteBranches.value = br.remotes || []; } }
  else showGitMsg(res.error || 'Fetch failed', true);
}

async function doPull() {
  gitBusy.value = true;
  showGitMsg('Pulling…');
  const res = await window.api.gitPull(viewedPath.value);
  gitBusy.value = false;
  if (res.ok) { showGitMsg('Pulled'); await reload(); }
  else showGitMsg(res.error || 'Pull failed', true);
}

async function generateCommitMsg(style = 'short') {
  generating.value = true; gitBusy.value = true;
  const res = await window.api.gitGenerateCommitMsg(viewedPath.value, style);
  generating.value = false; gitBusy.value = false;
  if (res.ok) commitMessage.value = res.message;
  else showGitMsg(res.error || 'Generation failed', true);
}

async function doCommit() {
  if (!commitMessage.value.trim()) return;
  gitBusy.value = true;
  // The boxes in the tree decide — see ChangeTree.vue. Copied flat: a ref
  // holding an array hands back a reactive Proxy, which structured clone
  // refuses — see the same call in SessionSidePanelApp.vue.
  const res = await window.api.gitCommit(viewedPath.value, commitMessage.value.trim(), [...commitPaths.value]);
  gitBusy.value = false;
  if (res.ok) { showGitMsg('Committed'); commitMessage.value = ''; await reload(); }
  else showGitMsg(res.error || 'Commit failed', true);
}

// Track files git does not know about yet — the tree above offers them, and
// this is the `git add` that used to need a terminal.
async function doGitAdd(paths) {
  if (!paths?.length || gitBusy.value) return;
  gitBusy.value = true;
  const res = await window.api.gitAdd(viewedPath.value, paths);
  gitBusy.value = false;
  if (res?.ok) { showGitMsg(paths.length === 1 ? 'Added' : `Added ${paths.length} files`); await reload(); }
  else showGitMsg(res?.error || 'Add failed', true);
}

async function doPush() {
  confirmPush.value = false;
  gitBusy.value = true;
  showGitMsg('Pushing…');
  // Whatever the last push offered belongs to the last push.
  pushLink.value = null;
  const res = await window.api.gitPush(viewedPath.value);
  gitBusy.value = false;
  if (res.ok) {
    showGitMsg('Pushed successfully');
    pushLink.value = res.link || null;
    await reload();
  } else showGitMsg(res.error || 'Push failed', true);
}

async function doCreateBranch() {
  const name = newBranchName.value.trim();
  if (!name) return;
  showCreateBranch.value = false;
  gitBusy.value = true;
  const res = await window.api.gitCreateBranch(viewedPath.value, name, checkoutBranch.value);
  gitBusy.value = false;
  if (res.ok) {
    showGitMsg(checkoutBranch.value ? `Switched to new branch "${name}"` : `Created branch "${name}"`);
    newBranchName.value = '';
    checkoutBranch.value = true;
    const br = await window.api.gitBranches(viewedPath.value).catch(() => null);
    if (br?.ok) { branches.value = br.branches; remoteBranches.value = br.remotes || []; }
    await reload();
  } else {
    showGitMsg(res.error || 'Failed to create branch', true);
  }
}

async function reload() {
  const p = viewedPath.value;
  if (!p) return;
  const det = await window.api.getProjectDetail(p).catch(() => null);
  detail.value = det;
  _pushProjectInfo(p, det);
}

const statsRefreshing = ref(false);

async function refreshStats() {
  const p = viewedPath.value;
  if (!p || statsRefreshing.value) return;
  statsRefreshing.value = true;
  try {
    const [det, br] = await Promise.all([
      window.api.getProjectDetail(p).catch(() => null),
      window.api.gitBranches(p).catch(() => null),
    ]);
    if (det) detail.value = det;
    if (br?.ok) { branches.value = br.branches; remoteBranches.value = br.remotes || []; }
    _pushProjectInfo(p, det);
  } finally {
    statsRefreshing.value = false;
  }
}

function _pushProjectInfo(path, det) {
  if (!det) return;
  window.vueProjects?.updateProjectInfo?.(path, {
    branch: det.branch,
    added: det.totalAdded,
    deleted: det.totalDeleted,
    untracked: det.untrackedFiles?.length ?? 0,
    unpushedCount: det.unpushedCommits?.length ?? 0,
    containers: det.containers,
  });
}

function setViewedPath(path) {
  if (path === viewedPath.value) return;
  fileTree.value = [];
  viewedPath.value = path;
  props.callbacks.viewing?.(path);
}

// The tree on screen can be removed from under the page, by an agent or git.
watch(worktrees, (trees) => {
  if (trees.length && !trees.some(t => t.projectPath === viewedPath.value)) setViewedPath(project.value.projectPath);
});

async function doCreateTree() {
  const branch = newTreeBranch.value.trim();
  if (!branch || gitBusy.value) return;
  gitBusy.value = true;
  const res = await window.api.createWorktree(viewedPath.value, { branch });
  gitBusy.value = false;
  if (!res?.ok) { showGitMsg(res?.error || 'Could not create the tree', true, 8000); return; }
  showCreateTree.value = false;
  newTreeBranch.value = '';
  setViewedPath(res.path);
}

async function deleteWorktree(tree) {
  const { branch } = tree.tree;
  if (!confirm(`Delete the working tree "${treeTitle(tree)}"${branch ? ` and its branch "${branch}"` : ''}?\n\n${tree.projectPath}\n\nThe folder goes with everything uncommitted in it. This cannot be undone.`)) return;
  const res = await window.api.deleteWorktree(project.value.projectPath, tree.projectPath);
  if (!res.ok) { showGitMsg(res.error || 'Failed to delete worktree', true); return; }
  setViewedPath(project.value.projectPath);
  showGitMsg(`Deleted worktree "${treeName(tree)}"${res.branch ? ` and branch "${res.branch}"` : ''}`);
}

// Full height on the Sessions tab, the same landing a board card's double
// click gives you — the project page has no pane to run a terminal in.
function openSessionFull(session) {
  window.vueApp?.setTab?.('sessions');
  window.__sb?.openSession?.(session);
}

const sessionTitle = (s) => titleOfSession(s, s.sessionId);

function openExternal(url) { window.api?.openExternal?.(url); }

async function loadAvatar() {
  if (!project.value) return;
  const url = await window.api.getProjectAvatar(project.value.projectPath).catch(() => null);
  avatarDataUrl.value = url;
  if (url) store.avatarDataUrls[project.value.projectPath] = url;
}

async function updateAvatar() {
  if (!project.value || !detail.value?.remoteUrl) return;
  avatarLoading.value = true;
  try {
    const url = await window.api.fetchGitlabAvatar(project.value.projectPath, detail.value.remoteUrl);
    avatarDataUrl.value = url;
    if (url) store.avatarDataUrls[project.value.projectPath] = url;
    else delete store.avatarDataUrls[project.value.projectPath];
  } catch (e) {
    console.error('Avatar fetch failed:', e);
  } finally {
    avatarLoading.value = false;
  }
}
function newSession(e) {
  const tree = worktrees.value.find(t => t.projectPath === viewedPath.value) || project.value;
  if (tree) props.callbacks.newSession?.(tree, e?.currentTarget);
}

// ── Periodic git refresh when active sessions are running ─────────
let _gitRefreshTimer = null;

onMounted(() => {
  _gitRefreshTimer = setInterval(async () => {
    const p = viewedPath.value;
    if (!p || !liveSessions.value.length) return;
    const det = await window.api.getProjectDetail(p).catch(() => null);
    if (det) detail.value = det;
  }, 30000);
});

onUnmounted(() => clearInterval(_gitRefreshTimer));

// ── Expose ────────────────────────────────────────────────────────
defineExpose({
  /** `path`: which of its trees to show; the main one unless said. */
  open(proj, path = proj?.projectPath) {
    project.value = proj;
    viewedPath.value = path || '';
    _openCount.value++;
  },
  close() {
    project.value = null; viewedPath.value = '';
    detail.value = null; activeDiff.value = null; activeFile.value = null;
    if (agentFile.value) closeAgentFile();
    agentData.value = null;
    closeTerm();
  },
  setTab(tab) { activeTab.value = tab; },
  setViewedPath,
  /**
   * Open one file, editable — the hand-off from the session side panel's
   * read-only view of the same file.
   *
   * The tree is not waited for: it is the list beside the editor, not the way
   * to the file, and switching the tab already starts loading it.
   *
   * @param {string} relPath path relative to the project root
   */
  async openFile(relPath) {
    activeTab.value = 'files';
    await openFileFromTree(relPath);
  },
});
</script>
