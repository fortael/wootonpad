<template>
  <!-- A diff takes the whole session area: two columns of code do not fit in
       a panel. The conversation stays where it is underneath. -->
  <aside
    ref="panelRef"
    class="sbx-sidepanel"
    :class="{ 'is-full': activeDiff }"
    tabindex="-1"
    @keydown.esc="onEscape"
  >
    <!-- Drag to resize. Every width change has to refit the session terminal:
         xterm owns its cols/rows and hands them to the PTY, so a narrower
         terminal that was not refitted makes the CLI wrap at the old width. -->
    <div
      class="sbx-sidepanel__grip"
      :class="{ 'is-dragging': dragging }"
      title="Drag to resize"
      @mousedown.prevent="startDrag"
      @dblclick="resetWidth"
    ></div>

    <div class="sbx-sidepanel__body">
      <!-- A file someone clicked in the conversation. Same overlay shape as the
           diff, and for the same reason: the answer to "what is in that file"
           belongs beside the session, not in place of it. -->
      <header v-if="viewedFile" class="sbx-sidepanel__head">
        <button
          type="button"
          class="sbx-sidepanel__backbtn"
          data-tooltip="Close file"
          aria-label="Close file"
          @click="closeFile"
        >
          <SbIcon name="chevron-down" :size="13" class="sbx-sidepanel__backchev" />
          Back
        </button>
        <span class="sbx-sidepanel__difffile" :title="viewedFile">{{ baseOf(viewedFile) }}</span>
        <span class="sbx-sidepanel__spacer"></span>
        <!-- Read-only here on purpose: this is a reference while you read the
             conversation. Editing is a different task, and the Projects tab is
             where the tree, the save button and the rest of it already live. -->
        <button
          v-if="editableRelPath"
          type="button"
          class="sbx-sidepanel__iconbtn"
          data-tooltip="Open for editing in Projects"
          aria-label="Open for editing in Projects"
          @click="editInProjects"
        >
          <SbIcon name="notebook-pen" :size="12" />
        </button>
        <button
          type="button"
          class="sbx-sidepanel__iconbtn"
          data-tooltip="Close panel"
          aria-label="Close panel"
          @click="close"
        >
          <SbIcon name="x" :size="13" />
        </button>
      </header>

      <!-- The diff takes the header over rather than stacking a second bar. -->
      <header v-else-if="activeDiff" class="sbx-sidepanel__head">
        <button
          type="button"
          class="sbx-sidepanel__backbtn"
          data-tooltip="Back to changes"
          aria-label="Back to changes"
          @click="closeDiff"
        >
          <SbIcon name="chevron-down" :size="13" class="sbx-sidepanel__backchev" />
          Back
        </button>
        <span class="sbx-sidepanel__difffile" :title="activeDiff.filePath">{{ baseOf(activeDiff.filePath) }}</span>
        <span class="sbx-sidepanel__diffpath">{{ activeDiff.filePath }}</span>
        <span class="sbx-sidepanel__spacer"></span>
        <span v-if="gitMsg" class="pv-git-msg" :class="{ error: gitMsgError }">{{ gitMsg }}</span>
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
        <span class="sbx-sidepanel__diffcount">{{ diffIndex + 1 }}/{{ changedFiles.length }}</span>
        <button
          type="button" class="sbx-sidepanel__iconbtn" data-tooltip="Previous file"
          aria-label="Previous file" :disabled="diffIndex <= 0" @click="stepDiff(-1)"
        >
          <SbIcon name="chevron-down" :size="12" class="sbx-sidepanel__prevchev" />
        </button>
        <button
          type="button" class="sbx-sidepanel__iconbtn" data-tooltip="Next file"
          aria-label="Next file" :disabled="diffIndex >= changedFiles.length - 1" @click="stepDiff(1)"
        >
          <SbIcon name="chevron-down" :size="12" class="sbx-sidepanel__nextchev" />
        </button>
      </header>

      <!-- A note or plan open for editing. Same overlay shape as the diff: at
           this width a second bar is a row the editor does not get. -->
      <header v-else-if="editingDoc" class="sbx-sidepanel__head">
        <button
          type="button"
          class="sbx-sidepanel__backbtn"
          :data-tooltip="docDirty ? 'Discard changes and go back' : 'Back'"
          aria-label="Close editor"
          @click="closeDoc"
        >
          <SbIcon name="chevron-down" :size="13" class="sbx-sidepanel__backchev" />
          Back
        </button>
        <span class="sbx-sidepanel__difffile" :title="editingDoc.filePath">{{ editingDoc.title }}</span>
        <span v-if="docDirty" class="sbx-sidepanel__dot" title="Unsaved changes"></span>
        <span class="sbx-sidepanel__spacer"></span>
        <button
          type="button"
          class="sbx-sidepanel__iconbtn"
          data-tooltip="Open in the main view"
          aria-label="Open in the main view"
          @click="expandDoc"
        >
          <SbIcon name="maximize-2" :size="12" />
        </button>
        <button
          type="button"
          class="sbx-sidepanel__iconbtn"
          :disabled="!docDirty || docSaving"
          data-tooltip="Save (⌘S)"
          aria-label="Save"
          @click="saveDoc"
        >
          <SbIcon name="check" :size="13" />
        </button>
      </header>

      <header v-else class="sbx-sidepanel__head sbx-sidepanel__head--stacked">
        <div class="sbx-sidepanel__headrow">
          <span class="sbx-sidepanel__title">{{ activeTab?.label }}</span>
          <span v-if="tab === 'changes' && detail?.totalAdded" class="pv-added">+{{ detail.totalAdded }}</span>
          <span v-if="tab === 'changes' && detail?.totalDeleted" class="pv-deleted">&minus;{{ detail.totalDeleted }}</span>
          <span class="sbx-sidepanel__spacer"></span>
          <button
            v-if="tab !== 'shell' && tab !== 'mods'"
            type="button"
            class="sbx-sidepanel__iconbtn"
            :class="{ 'is-busy': loading }"
            data-tooltip="Refresh"
            aria-label="Refresh"
            @click="load(); workLinksRef?.refresh(true); memberLinksRef?.refresh(true)"
          >
            <SbIcon name="refresh-cw" :size="12" />
          </button>
          <button
            type="button"
            class="sbx-sidepanel__iconbtn"
            data-tooltip="Close panel"
            aria-label="Close panel"
            @click="close"
          >
            <SbIcon name="x" :size="13" />
          </button>
        </div>
        <!-- Branch and folder of whichever project the pane is looking at: a
             group session's is the one picked below, not the group's folder.
             A line of their own: next to the title and the buttons, either one
             being long left no room for the other. -->
        <div v-if="scope !== 'chat' && tab !== 'group' && tab !== 'mods'" class="sbx-sidepanel__where">
          <template v-if="isGroup && tab === 'tree'">
            <SbIcon name="layers" :size="12" tone="muted" />
            <span class="sbx-sidepanel__branch" :title="groupDir">{{ subject?.group?.name || baseOf(groupDir) }}</span>
          </template>
          <template v-else>
          <SbIcon name="git-branch" :size="12" tone="muted" />
          <span class="sbx-sidepanel__branch" :title="detail?.branch || ''">{{ detail?.branch || '—' }}</span>
          <span class="sbx-sidepanel__path" :title="projectPath">{{ shortPath }}</span>
          </template>
        </div>
      </header>

      <!-- ── Which project of the group ──────────────────────────────────
           A group session works in several repositories at once, and a
           working tree, a compose file and a shell each belong to exactly
           one of them. So those panes pick one here rather than pretending
           the group has a tree of its own. -->
      <GroupProjectTabs
        v-if="isGroup && PROJECT_SCOPED.has(tab) && tab !== 'tree' && !viewedFile && !activeDiff && !editingDoc"
        :paths="groupProjects" :active="projectPath" :counts="groupCounts" @pick="scopeTo"
      />

      <!-- ── File overlay ────────────────────────────────────────────── -->
      <div v-if="viewedFile" class="sbx-sidepanel__pane sbx-sidepanel__pane--diff">
        <div v-if="fileError" class="pv-empty">{{ fileError }}</div>
        <div v-show="!fileError" ref="fileHostRef" class="sbx-sidepanel__diffhost"></div>
      </div>

      <!-- ── Diff overlay ────────────────────────────────────────────── -->
      <div v-else-if="activeDiff" class="sbx-sidepanel__pane sbx-sidepanel__pane--diff">
        <div ref="diffHostRef" class="sbx-sidepanel__diffhost pv-diff-container"></div>
      </div>

      <!-- ── Note / plan editor ──────────────────────────────────────
           Markdown source, because that is what these files are and what the
           main view edits too. A note is rarely only checkboxes — the prose
           around them is half the point. -->
      <div v-else-if="editingDoc" class="sbx-sidepanel__pane sbx-sidepanel__pane--doc">
        <!-- A note's deadline and projects, set above its text rather than by
             editing the frontmatter. -->
        <NoteMetaBar
          v-if="editingDoc.kind === 'note'"
          :filename="editingDoc.filename"
          :before-change="saveDocFirst"
          @changed="reloadDoc"
        />
        <!-- The app's own Markdown editor, the same CodeMirror the main view
             and the Projects tab use — highlighting, folding, ⌘F, ⌘S. -->
        <div ref="docHostRef" class="sbx-doc__editor" @keydown="onDocKey"></div>
        <div class="sbx-doc__foot">
          <span class="sbx-doc__hint">{{ docError || (docDirty ? 'Unsaved — ⌘S' : docSavedNote) }}</span>
          <button type="button" class="sbx-sidepanel__linkbtn" @click="expandDoc">Open full view</button>
        </div>
      </div>

      <!-- ── Group: the projects and the task's own files ──────────────
           What the session spans, and the two files that describe the task:
           CLAUDE.md (generated from the group's manifest) and MEMORY.md (kept
           by the session itself). Both open read-only over this pane. -->
      <!-- ── Buddy's memory ──────────────────────────────────────────
           Claude Code's own auto-memory for Buddy's folder — the real files,
           as the CLI loads them (chat-agent.js): the MEMORY.md index first,
           then one file per fact. Buddy writes them itself as it learns about
           your projects, ongoing work and how you like things. Each card opens
           the file in the read-only viewer, soft-wrapped; the list itself shows
           only the cards, so it stays short however much Buddy remembers. -->
      <div v-else-if="tab === 'memory'" class="sbx-sidepanel__pane sbx-grouppane">
        <div class="sbx-sidepanel__seclabel">
          Buddy's memory
          <span class="sbx-memory__count">{{ memory.files.length }}</span>
        </div>

        <div v-if="!memory.files.length" class="pv-empty">
          Nothing remembered yet. Buddy saves what it learns about your projects, ongoing work and
          preferences here on its own, and every conversation starts from it.
        </div>

        <div v-for="file in memory.files" :key="file.name" class="sbx-memory__file">
          <button
            type="button"
            class="sbx-grouppane__file"
            @click="openMemoryFile(file)"
          >
            <SbIcon :name="file.name === 'MEMORY.md' ? 'brain' : 'file'" :size="13" tone="muted" />
            <span class="sbx-grouppane__filename">{{ file.name }}</span>
            <span class="sbx-grouppane__filemeta">{{ lineCount(file.content) }} lines · {{ relTime(file.modified) }}</span>
            <span v-if="file.name === 'MEMORY.md'" class="sbx-grouppane__filehint">the index — loaded into every conversation</span>
          </button>
        </div>

        <div v-if="memory.dir" class="sbx-grouppane__dir" :title="memory.dir">{{ memory.dir }}</div>
      </div>

      <div v-else-if="tab === 'group'" class="sbx-sidepanel__pane sbx-grouppane">
        <WorkLinks ref="workLinksRef" :project-path="subject?.group?.dir || groupDir" />

        <div class="sbx-sidepanel__seclabel">Projects</div>
        <div
          v-for="gp in groupProjects"
          :key="gp"
          class="sbx-grouppane__row"
          :title="gp"
        >
          <ProjectAvatar class="sbx-grouppane__avatar" :project-path="gp" />
          <span class="sbx-grouppane__name" @click="openProject(gp)">{{ baseOf(gp) }}</span>
          <span class="sbx-grouppane__path">{{ labelOf(gp) || shortOf(gp) }}</span>
          <span class="sbx-sidepanel__spacer"></span>
          <span v-if="groupCounts[gp]?.changedCount" class="sbx-sidepanel__subcount">{{ groupCounts[gp].changedCount }}</span>
          <span v-if="groupCounts[gp]?.unpushedCount" class="sbx-sidepanel__subcount is-unpushed">{{ groupCounts[gp].unpushedCount }}↑</span>
          <button type="button" class="sbx-todo__act" data-tooltip="Uncommitted changes" aria-label="Uncommitted changes" @click="scopeTo(gp, 'changes')">
            <SbIcon name="file-diff" :size="12" tone="muted" />
          </button>
          <button type="button" class="sbx-todo__act" data-tooltip="Open a shell here" aria-label="Open a shell here" @click="scopeTo(gp, 'shell')">
            <SbIcon name="terminal" :size="12" tone="muted" />
          </button>
          <button type="button" class="sbx-todo__act" data-tooltip="Open project" aria-label="Open project" @click="openProject(gp)">
            <SbIcon name="square-arrow-out-up-right" :size="12" tone="muted" />
          </button>
        </div>

        <div class="sbx-sidepanel__seclabel">Task files</div>
        <button
          v-for="doc in groupDocs"
          :key="doc.name"
          type="button"
          class="sbx-grouppane__file"
          :class="{ 'is-missing': !doc.exists }"
          :disabled="!doc.exists"
          @click="openGroupDoc(doc)"
        >
          <SbIcon :name="doc.icon" :size="13" tone="muted" />
          <span class="sbx-grouppane__filename">{{ doc.name }}</span>
          <span class="sbx-grouppane__filemeta">{{ doc.exists ? `${doc.lines} lines` : 'not written yet' }}</span>
          <span class="sbx-grouppane__filehint">{{ doc.hint }}</span>
        </button>
        <div class="sbx-grouppane__dir" :title="groupDir">{{ groupDir }}</div>
      </div>

      <!-- ── Changes: working tree / commits ─────────────────────────── -->
      <template v-else-if="tab === 'changes'">
        <!-- Two views of the same git pane rather than a fourth rail button:
             writing a commit and pushing it are the same errand. -->
        <div class="sbx-sidepanel__subtabs">
          <button
            type="button" class="sbx-sidepanel__subtab"
            :class="{ 'is-active': changesView === 'files' }"
            @click="changesView = 'files'"
          >Changes<span v-if="changedFiles.length" class="sbx-sidepanel__subcount">{{ changedFiles.length }}</span></button>
          <button
            type="button" class="sbx-sidepanel__subtab"
            :class="{ 'is-active': changesView === 'commits' }"
            @click="changesView = 'commits'"
          >Commits<span v-if="unpushedCommits.length" class="sbx-sidepanel__subcount is-unpushed">{{ unpushedCommits.length }}</span></button>
          <EditorPicker :external="external" @error="showGitMsg($event, true)" />
        </div>

        <template v-if="changesView === 'commits'">
          <div class="sbx-sidepanel__pane sbx-sidepanel__pane--commits">
            <template v-if="unpushedCommits.length">
              <div class="sbx-sidepanel__seclabel is-unpushed">
                {{ unpushedCommits.length }} unpushed
              </div>
              <div v-for="c in unpushedCommits" :key="'u' + c.hash" class="pv-commit-item sbx-sidepanel__commititem is-unpushed">
                <span class="pv-commit-hash">{{ c.hash }}</span>
                <span class="pv-commit-msg" :title="c.message">{{ c.message }}</span>
                <span class="pv-commit-date">{{ c.date }}</span>
              </div>
            </template>

            <div v-if="pushedCommits.length" class="sbx-sidepanel__seclabel">Recent</div>
            <div v-for="c in pushedCommits" :key="c.hash" class="pv-commit-item sbx-sidepanel__commititem">
              <span class="pv-commit-hash">{{ c.hash }}</span>
              <span class="pv-commit-msg" :title="c.message">{{ c.message }}</span>
              <span class="pv-commit-date">{{ c.date }}</span>
            </div>

            <div v-if="!commits.length && !unpushedCommits.length" class="pv-empty">
              {{ loading && !detail ? 'Loading…' : 'No commits' }}
            </div>
          </div>

          <div class="sbx-sidepanel__commit">
            <!-- Says what the push will do rather than refusing it: a branch
                 with no upstream gets one — see git-push-target.js. -->
            <div v-if="push.willSetUpstream && push.canPush" class="sbx-sidepanel__gitmsg">
              Will set upstream to {{ push.label }}.
            </div>
            <div v-else-if="push.reason && !push.canPush" class="sbx-sidepanel__gitmsg">{{ push.reason }}</div>
            <div class="sbx-sidepanel__commitrow">
              <span class="sbx-sidepanel__genlabel" :title="push.label">{{ push.label }}</span>
              <span class="sbx-sidepanel__spacer"></span>
              <!-- Two-step rather than a modal: pushing publishes to a remote,
                   so it should not be one stray click, and a 380px column is
                   the wrong place for a dialog. -->
              <button
                v-if="!confirmPush"
                type="button" class="pv-action-btn"
                :disabled="gitBusy || !push.canPush"
                @click="confirmPush = true"
              >Push{{ unpushedCommits.length ? ` (${unpushedCommits.length})` : '' }}</button>
              <template v-else>
                <button type="button" class="pv-gen-style-btn" @click="confirmPush = false">Cancel</button>
                <button type="button" class="pv-action-btn" :disabled="gitBusy" @click="doPush">Confirm push</button>
              </template>
            </div>
            <div v-if="gitMsg" class="sbx-sidepanel__gitmsg" :class="{ 'is-error': gitMsgError }">{{ gitMsg }}</div>
            <PushLinkNotice :link="pushLink" @dismiss="pushLink = null" />
          </div>
        </template>

        <template v-else>
        <div class="sbx-sidepanel__pane sbx-sidepanel__pane--files">
          <!-- A tree, not a column of full paths: nine files under the same
               four directories repeated that prefix nine times and pushed the
               only part that differs off the right edge. Untracked files are
               in there too, with the `git add` that used to need a terminal. -->
          <ChangeTree
            :files="changedFiles"
            :untracked="untrackedFiles"
            :open-untracked="!!external.editor"
            :hidden-count="hiddenNoise"
            :loading-file="loadingFile || ''"
            :busy="gitBusy"
            :empty-text="loading && !detail ? 'Loading…' : 'Working tree clean'"
            @open="openDiff"
            @add="doGitAdd"
            @update:included="commitPaths = $event"
          />
        </div>

        <!-- Committing from here is the point: the session that made the
             changes is right there, so going to the Projects tab to write the
             message is a trip for nothing. -->
        <div v-if="changedFiles.length" class="sbx-sidepanel__commit">
          <textarea
            v-if="!generating"
            class="pv-commit-input sbx-sidepanel__commitinput"
            placeholder="Commit message…"
            v-model="commitMessage"
            rows="3"
          ></textarea>
          <div v-else class="sbx-sidepanel__generating">Generating…</div>
          <div class="sbx-sidepanel__commitrow">
            <span class="sbx-sidepanel__genlabel">Claude:</span>
            <button
              type="button" class="pv-gen-style-btn"
              :disabled="gitBusy || generating" title="One-sentence commit message"
              @click="generateCommitMsg('short')"
            >short</button>
            <button
              type="button" class="pv-gen-style-btn"
              :disabled="gitBusy || generating" title="Title + bullet list of key changes"
              @click="generateCommitMsg('descriptive')"
            >detailed</button>
            <span class="sbx-sidepanel__spacer"></span>
            <button
              type="button" class="pv-action-btn"
              :disabled="gitBusy || !commitMessage.trim() || !commitPaths.length"
              @click="doCommit"
            >Commit{{ partialCommit ? ` (${commitPaths.length})` : '' }}</button>
          </div>
          <!-- Untracked files are not committed — see git-staging.js. Said out
               loud, because "it did not commit my new file" is the mirror of
               the bug this fixed: a commit must be exactly the list above, and
               what is outside it has to be visible rather than silent. -->
          <div v-if="untrackedFiles.length" class="sbx-untracked" :title="untrackedFiles.join('\n')">
            <SbIcon name="circle-dot" :size="11" tone="muted" />
            {{ untrackedFiles.length }} untracked file{{ untrackedFiles.length === 1 ? '' : 's' }} not committed
          </div>
          <!-- Who the commit will be authored as. Easy to be in a worktree or a
               repo with a local override and not notice until after the fact. -->
          <div v-if="gitUser.name || gitUser.email" class="pv-git-user">
            <SbIcon name="users" :size="11" />
            <span class="pv-git-user-name">{{ gitUser.name }}</span>
            <span v-if="gitUser.email" class="pv-git-user-email">&lt;{{ gitUser.email }}&gt;</span>
          </div>
          <div v-if="gitMsg" class="sbx-sidepanel__gitmsg" :class="{ 'is-error': gitMsgError }">{{ gitMsg }}</div>
          <PushLinkNotice :link="pushLink" @dismiss="pushLink = null" />
        </div>
        </template>
      </template>

      <!-- ── Mods ────────────────────────────────────────────────────
           Panes Claude Code mods opened in this SDK session, drawn from the
           tree the CLI hands over — see mod-surface.js. Several are tabs, as
           the CLI's own frame draws them; the close mark asks the mod, which
           may keep its pane open. -->
      <div v-else-if="tab === 'mods'" class="sbx-sidepanel__pane sbx-modpane">
        <div v-if="modPanes.length > 1" class="sbx-sidepanel__subtabs sbx-modpane__tabs">
          <button
            v-for="pane in modPanes"
            :key="pane.id"
            type="button"
            class="sbx-sidepanel__subtab"
            :class="{ 'is-active': pane.id === shownModPane?.id }"
            :title="pane.plugin"
            @click="showModPane(pane.id)"
          >{{ pane.title }}</button>
        </div>
        <div v-if="shownModPane" class="sbx-modpane__head">
          <span class="sbx-modpane__title">{{ shownModPane.title }}</span>
          <span class="sbx-modpane__plugin">{{ shownModPane.plugin }}</span>
          <span class="sbx-sidepanel__spacer"></span>
          <button
            type="button"
            class="sbx-sidepanel__iconbtn"
            data-tooltip="Close this pane"
            aria-label="Close this pane"
            @click="closeModPane(shownModPane.id)"
          >
            <SbIcon name="x" :size="12" />
          </button>
        </div>
        <ModSurface
          v-if="shownModPane"
          :key="sessionId + ':' + shownModPane.id"
          :session-id="sessionId"
          component="Pane"
          :instance-id="shownModPane.id"
          :title="shownModPane.title"
        />
        <div v-else class="pv-empty">No mod has a pane open in this session.</div>
      </div>

      <!-- ── Containers ──────────────────────────────────────────────── -->
      <div v-else-if="tab === 'containers'" class="sbx-sidepanel__pane sbx-sidepanel__pane--containers">
        <template v-if="containers.length">
          <div
            v-for="c in containers" :key="c.name"
            class="pv-container-row"
            :class="{ running: (c.state || '').includes('running') }"
            :title="c.status || c.state"
          >
            <span class="pv-container-dot"></span>
            <span class="pv-container-name">{{ c.name }}</span>
            <span class="pv-container-state">{{ c.status || c.state }}</span>
            <span v-if="c.ports" class="pv-container-ports">{{ c.ports }}</span>
          </div>
        </template>
        <div v-else class="pv-empty">{{ loading && !detail ? 'Loading…' : 'No compose services' }}</div>
      </div>

      <!-- ── Working tree ────────────────────────────────────────────
           What is being worked on in this folder, and what Claude is told
           there. -->
      <template v-else-if="tab === 'tree'">
        <div class="sbx-sidepanel__pane">
          <!-- A group's links are the whole group's, so they come before the
               choice of project; what is under it is that project's own. -->
          <template v-if="isGroup">
            <WorkLinks ref="workLinksRef" :project-path="subject?.group?.dir || groupDir" />
            <GroupProjectTabs class="is-inline" :paths="groupProjects" :active="projectPath" :counts="groupCounts" @pick="scopeTo" />
            <WorkLinks v-if="memberHasWork" ref="memberLinksRef" :project-path="projectPath" />
          </template>
          <WorkLinks v-else ref="workLinksRef" :project-path="projectPath" />

          <!-- What Claude is told about the project before anything is asked. -->
          <template v-if="instructions.length">
            <div class="sbx-sidepanel__seclabel">Instructions</div>
            <div v-for="file in instructions" :key="file.scope" class="sbx-todo sbx-todo--plan" :title="file.filePath" @click="editInstructions(file)">
              <div class="sbx-todo__head">
                <SbIcon :name="file.scope === 'mine' ? 'lock' : 'users'" :size="12" tone="muted" />
                <span class="sbx-todo__title">{{ file.scope === 'mine' ? 'Only for me' : 'For the project' }}</span>
                <span v-if="file.exists" class="sbx-todo__count">{{ file.lines }} line{{ file.lines === 1 ? '' : 's' }}</span>
                <span v-else class="sbx-sidepanel__linkbtn">+ Add</span>
              </div>
              <span v-if="file.preview" class="sbx-instructions__preview">{{ file.preview }}</span>
              <span class="sbx-todo__meta">{{ file.name }} · {{ file.scope === 'mine' ? 'on this computer, not in git' : 'in the repository, for everyone' }}</span>
            </div>
          </template>
        </div>
      </template>

      <!-- ── TODOs and plans ─────────────────────────────────────────
           The account's notes that name this project, and the plans that
           mention it. Both are Markdown in the account's Claude home, and both
           open in the same editor the Plans tab uses. -->
      <template v-else-if="tab === 'todos'">
        <div class="sbx-sidepanel__pane">
          <div class="sbx-sidepanel__seclabel">
            Notes
            <button
              type="button"
              class="sbx-sidepanel__linkbtn"
              :data-tooltip="creatingNote ? 'Cancel' : 'New note related to this project'"
              @click="toggleNewNote"
            >{{ creatingNote ? 'Cancel' : '+ New' }}</button>
          </div>

          <!-- An inline field rather than a dialog: window.prompt does not
               exist in Electron, and a one-field dialog for a title would be
               heavier than the note it creates. -->
          <div v-if="creatingNote" class="sbx-doc__newrow">
            <input
              ref="newNoteInput"
              v-model="newNoteTitle"
              class="sbx-doc__input"
              placeholder="Note title"
              @keydown.enter.prevent="createNote"
              @keydown.escape="toggleNewNote"
            />
            <button type="button" class="sbx-sidepanel__linkbtn" @click="createNote">Create</button>
          </div>

          <div v-if="!liveProjectNotes.length" class="pv-empty">
            {{ archivedProjectNotes.length ? 'Every note here is archived.' : 'No notes for this project yet.' }}
          </div>

          <div
            v-for="note in shownProjectNotes"
            :key="note.filename"
            class="sbx-todo"
            :class="{ 'is-archived': note.archived }"
          >
            <div class="sbx-todo__head" @click="editNote(note)">
              <span class="sbx-todo__title">{{ note.title }}</span>
              <span v-if="note.total" class="sbx-todo__count" :class="{ 'is-done': note.done === note.total }">
                {{ note.done }}/{{ note.total }}
              </span>
              <button
                type="button"
                class="sbx-todo__act"
                :data-tooltip="note.archived ? 'Bring back' : 'Archive'"
                :aria-label="note.archived ? 'Bring back' : 'Archive'"
                @click.stop="archiveNote(note, !note.archived)"
              ><SbIcon :name="note.archived ? 'archive-restore' : 'archive'" :size="11" tone="muted" /></button>
              <button
                type="button"
                class="sbx-todo__act"
                data-tooltip="Edit note"
                aria-label="Edit note"
                @click.stop="editNote(note)"
              ><SbIcon name="pencil" :size="11" tone="muted" /></button>
              <button
                type="button"
                class="sbx-todo__act"
                data-tooltip="Open in the main view"
                aria-label="Open in the main view"
                @click.stop="openNote(note)"
              ><SbIcon name="maximize-2" :size="11" tone="muted" /></button>
            </div>
            <div class="sbx-todo-meta">
              <DueChip v-if="note.nextDue && note.nextDue !== note.due" :due="note.nextDue" :hint="nextDueHint(note)" />
              <DueChip
                :due="note.due"
                :done="!!note.total && note.done === note.total"
                subject="list"
                icon="flag"
                editable
                @set="date => setNoteDue(note, date)"
              />
              <TodoProgress :done="note.done" :total="note.total" :overdue="overdueCount(note, today)" />
            </div>
            <!-- The whole note, prose and checkboxes in the order they were
                 written: a list of boxes without the text around them loses
                 the part that says why they are there. -->
            <div v-if="note.blocks?.length" class="sbx-todo__list">
              <template v-for="(block, i) in note.blocks" :key="i">
                <div
                  v-if="block.type === 'todo'"
                  class="sbx-todo__item"
                  :class="{ 'is-done': block.done }"
                  @click="toggleNoteTodo(note, block)"
                >
                  <SbIcon :name="block.done ? 'square-check-big' : 'square'" :size="12" tone="muted" />
                  <span class="sbx-todo__itemtext">{{ block.text || '(empty)' }}</span>
                  <DueChip :due="block.due" :done="block.done" editable @set="date => setTodoDue(note, block, date)" />
                </div>
                <p v-else class="sbx-todo__text" @click="editNote(note)">{{ block.text }}</p>
              </template>
            </div>
          </div>

          <button
            v-if="archivedProjectNotes.length"
            type="button"
            class="note-archived-toggle"
            @click="showArchivedNotes = !showArchivedNotes"
          >
            <SbIcon name="archive" :size="12" tone="muted" />
            {{ showArchivedNotes ? 'Hide archived' : `Archived (${archivedProjectNotes.length})` }}
          </button>

          <div class="sbx-sidepanel__seclabel">
            Plans
            <button
              type="button"
              class="sbx-sidepanel__linkbtn"
              @click="allPlans = !allPlans"
            >{{ allPlans ? 'Related only' : 'Show all' }}</button>
          </div>

          <div v-if="!visiblePlans.length" class="pv-empty">
            {{ allPlans ? 'No plans on this account.' : 'No plans mention this project.' }}
          </div>

          <div
            v-for="plan in visiblePlans"
            :key="plan.filename"
            class="sbx-todo sbx-todo--plan"
            @click="editPlan(plan)"
          >
            <div class="sbx-todo__head">
              <span class="sbx-todo__title">{{ plan.title || plan.filename }}</span>
              <button
                type="button"
                class="sbx-todo__act"
                data-tooltip="Open in the main view"
                aria-label="Open in the main view"
                @click.stop="openPlan(plan)"
              ><SbIcon name="maximize-2" :size="11" tone="muted" /></button>
            </div>
            <span class="sbx-todo__meta">{{ plan.filename }}</span>
          </div>
        </div>
      </template>

      <!-- ── Background tasks ────────────────────────────────────────
           Sub-agents this session spawned. Clicking one opens its transcript
           in the main area — the same viewer a session's own history uses. -->
      <template v-else-if="tab === 'tasks'">
        <div class="sbx-sidepanel__pane">
          <!-- Commands left running: they have no transcript to open, only an
               end to wait for or to bring about. -->
          <div v-for="task in commands" :key="task.id" class="sbx-agent is-running">
            <span class="sbx-agent__head">
              <span class="sbx-agent__dot is-running"></span>
              <span class="sbx-agent__type">{{ task.background ? 'background command' : 'command' }}</span>
              <span class="sbx-sidepanel__spacer"></span>
              <button
                v-if="task.kind === 'command'"
                type="button"
                class="jsonl-tool-live__act"
                :aria-expanded="outputOf === task.id"
                @click="toggleOutput(task.id)"
              >{{ outputOf === task.id ? 'Hide output' : 'Output' }}</button>
              <button v-if="task.background" type="button" class="jsonl-tool-live__act" @click="stopTask(task.id, $event)">Stop</button>
            </span>
            <span class="sbx-agent__desc">{{ task.title }}</span>
            <pre v-if="outputOf === task.id" ref="outputRef" class="sbx-agent__output">{{ outputText }}</pre>
          </div>

          <div v-if="!subagents.length && !commands.length" class="pv-empty">
            Nothing runs in the background, and this session has not spawned any sub-agents.
          </div>

          <button
            v-for="agent in subagents"
            :key="agent.agentId"
            type="button"
            class="sbx-agent"
            :class="{ 'is-running': agent.running }"
            @click="openSubagent(agent)"
          >
            <span class="sbx-agent__head">
              <span class="sbx-agent__dot" :class="{ 'is-running': agent.running, 'is-stopped': agent.stopped }"></span>
              <span class="sbx-agent__type">{{ agent.agentType }}</span>
              <span class="sbx-sidepanel__spacer"></span>
              <span
                class="sbx-agent__state"
                :class="{ 'is-stopped': agent.stopped }"
                :data-tooltip="agent.stopped ? 'Stopped with its session before it finished' : null"
              >{{ agent.running ? 'running' : agent.stopped ? 'stopped' : 'finished' }}</span>
              <!-- Inside the card, which is a button itself. -->
              <span
                v-if="liveAgents.get(agent.agentId)?.background"
                class="jsonl-tool-live__act"
                role="button"
                tabindex="0"
                @click.stop="stopTask(agent.agentId, $event)"
                @keydown.enter.stop.prevent="stopTask(agent.agentId, $event)"
              >Stop</span>
            </span>
            <span class="sbx-agent__desc">{{ agent.description || agent.agentId }}</span>
            <!-- What it last wrote, re-read on every line it writes (see the
                 watch below) — this is the part that moves. -->
            <span v-if="liveAgents.get(agent.agentId)?.doing" class="sbx-agent__last is-live">{{ liveAgents.get(agent.agentId).doing }}</span>
            <span v-else-if="agent.lastText" class="sbx-agent__last" :class="{ 'is-live': agent.running }">{{ agent.lastText }}</span>
            <span class="sbx-agent__meta">
              <span v-if="agent.tokens" class="sbx-agent__tokens" :title="tokenTitle(agent)">
                {{ formatTokens(agent.tokens) }} tokens
              </span>
              <span v-if="agent.toolUses">· {{ agent.toolUses }} tool{{ agent.toolUses === 1 ? '' : 's' }}</span>
              <span>· {{ agentWhen(agent) }}</span>
            </span>
          </button>
        </div>
      </template>

      <!-- ── Scratch shell ───────────────────────────────────────────── -->
      <!-- v-show, not v-if: the xterm instance is bound to this host element,
           and unmounting it on every tab switch would tear the PTY down and
           lose the user's scrollback and their shell state. -->
      <!-- An overlay covers the pane behind it, and the shell is the one pane
           that is not part of the v-if chain — without this it would show
           through a diff or a file. -->
      <div
        v-show="tab === 'shell' && !activeDiff && !viewedFile"
        class="sbx-sidepanel__pane sbx-sidepanel__pane--shell"
      >
        <div ref="shellHostRef" class="sbx-sidepanel__shellhost" @mousedown="focusShell"></div>
      </div>
    </div>
  </aside>
</template>

<script setup>
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { store } from '../store.js';
import SbIcon from './SbIcon.vue';
import PushLinkNotice from './PushLinkNotice.vue';
import ChangeTree from './ChangeTree.vue';
import { withoutNoise, countNoise } from '../git-noise.js';
import { useExternalEditor } from '../external-editor.js';
import EditorPicker from './EditorPicker.vue';
import { DIFF_MODES, diffMode, setDiffMode, createDiffView } from '../diff-mode.js';
import { tabsFor, panelTab, setSidePanelTab } from '../side-panel-tabs.js';
import ProjectAvatar from './ProjectAvatar.vue';
import DueChip from './DueChip.vue';
import WorkLinks from './WorkLinks.vue';
import GroupProjectTabs from './GroupProjectTabs.vue';
import { workRows } from '../../../work-links.js';
import TodoProgress from './TodoProgress.vue';
import NoteMetaBar from './NoteMetaBar.vue';
import ModSurface from './ModSurface.vue';
import { modState, refreshPanes, showPane, closePane } from '../mod-surface.js';
import { useToday, overdueCount, nextDueHint } from '../todo-dates.js';

// Two instances exist: beside the open session, and beside the Chat tab's
// assistant. Each takes its subject and its own open pane — see
// side-panel-tabs.js. The assistant's scope has no working tree, so nothing
// here that runs git, docker or a shell runs for it.
const props = defineProps({
  session: { type: Object, default: null },
  scope: { type: String, default: 'session' },   // 'session' | 'chat'
});
import { pushTarget } from '../git-push-target.js';

const WIDTH_KEY = 'sessionSidePanelWidth';
const MIN_WIDTH = 280;

const detail = ref(null);
const loading = ref(false);
const dragging = ref(false);
const shellHostRef = ref(null);
const shellReady = ref(false);

// Diff overlay + commit box, the two things that used to mean a trip to the
// Projects tab. Same IPC calls that tab makes — getFileDiff, gitGenerateCommitMsg,
// gitCommit — so behaviour cannot drift between the two places.
const activeDiff = ref(null);
const loadingFile = ref(null);
const diffHostRef = ref(null);
const commitMessage = ref('');
const generating = ref(false);
const gitBusy = ref(false);
const gitMsg = ref('');
// The merge/pull request the forge offered on the last push — see
// git-push-links.js. Outlives gitMsg on purpose: it is there to be clicked.
const pushLink = ref(null);
const gitMsgError = ref(false);
const changesView = ref('files');   // 'files' | 'commits'
const confirmPush = ref(false);
const gitUser = ref({ name: '', email: '' });
/** What a group's project is being used for, when it is a labelled working tree. */
const labelOf = path => (store.allProjects || []).find(p => p.projectPath === path)?.tree?.alias || '';
let diffView = null;
let gitMsgTimer = 0;

const subject = computed(() => props.session || store.headerSession);
const isChat = computed(() => props.scope === 'chat');
const tab = computed(() => panelTab(props.scope));
const activeTab = computed(() => tabsFor(subject.value, props.scope).find(t => t.id === tab.value) || null);

// ── Group sessions ────────────────────────────────────────────────
// A group session's own folder holds its instructions and nothing else; the
// work happens in the projects it spans. Panes that are about one working
// tree — changes, containers, the shell, a project's notes — are scoped to one
// of those, picked in the row under the header. See session-groups.js.
const PROJECT_SCOPED = new Set(['changes', 'containers', 'shell', 'tree', 'todos']);
const groupProjects = computed(() => subject.value?.groupProjects || []);
const isGroup = computed(() => groupProjects.value.length > 0);
const groupDir = computed(() => (isGroup.value ? subject.value?.projectPath || '' : ''));

// Remembered per session for as long as the app runs: stepping away to another
// session and back should land on the project you were looking at.
const scopedBySession = new Map();
const scopedProject = ref('');
watch(() => subject.value?.sessionId, (id) => {
  scopedProject.value = (id && scopedBySession.get(id)) || '';
}, { immediate: true });

function scopeTo(gp, paneId) {
  scopedProject.value = gp;
  if (subject.value?.sessionId) scopedBySession.set(subject.value.sessionId, gp);
  if (paneId) setSidePanelTab(paneId, props.scope);
}

// Everything in this panel is scoped to the OPEN SESSION's own project path,
// not to whatever the Projects tab happens to be showing — the session may be
// running in a worktree with its own branch and its own working tree. For a
// group, it is the project picked for it.
const projectPath = computed(() => {
  if (!isGroup.value) return subject.value?.projectPath || '';
  return groupProjects.value.includes(scopedProject.value) ? scopedProject.value : groupProjects.value[0];
});
const sessionId = computed(() => subject.value?.sessionId || '');

// ── Mods ──────────────────────────────────────────────────────────
const modPanes = computed(() => modState(sessionId.value)?.panes || []);
const shownModPane = computed(() => {
  const st = modState(sessionId.value);
  return modPanes.value.find(p => p.id === st?.shownId) || modPanes.value[0] || null;
});
function showModPane(id) { showPane(sessionId.value, id); }
function closeModPane(id) { closePane(sessionId.value, id); }
watch(sessionId, (id) => { if (id) refreshPanes(id); }, { immediate: true });

// Cached git counts for every project in the group, for the switcher's badges
// and the group pane — the same SQLite row the Projects tab reads.
const groupCounts = ref({});
async function loadGroupCounts() {
  if (!isGroup.value) { groupCounts.value = {}; return; }
  const paths = [...groupProjects.value];
  const rows = await Promise.all(paths.map(gp => window.api.getProjectGitCache(gp).catch(() => null)));
  const next = {};
  paths.forEach((gp, i) => { next[gp] = { changedCount: rows[i]?.changedCount || 0, unpushedCount: rows[i]?.unpushedCount || 0 }; });
  groupCounts.value = next;
}

const groupDocs = ref([]);
const DOCS = [
  { name: 'MEMORY.md', icon: 'notebook-pen', hint: 'what the session has learned about the task' },
  { name: 'CLAUDE.md', icon: 'book-open', hint: 'the task and its projects, as the session was told' },
];
async function loadGroupDocs() {
  const dir = groupDir.value;
  if (!dir) { groupDocs.value = []; return; }
  const read = await Promise.all(DOCS.map(d => window.api.readFileForPanel(`${dir}/${d.name}`).catch(() => null)));
  if (groupDir.value !== dir) return;
  groupDocs.value = DOCS.map((d, i) => ({
    ...d,
    path: `${dir}/${d.name}`,
    exists: !!read[i]?.ok,
    lines: read[i]?.ok ? read[i].content.split('\n').length : 0,
  }));
}

function openGroupDoc(doc) {
  if (doc.exists) store.sidePanelFile = doc.path;
}

function openProject(gp) { window.__sb?.openProjectByPath?.(gp); }

// ── Buddy's memory ────────────────────────────────────────────────
// The CLI's auto-memory folder for Buddy, read whenever the pane is showing and
// again whenever a file in it changes — main.js watches the folder
// (buddy-memory-changed → store.buddyMemoryRevision).
const memory = ref({ dir: null, files: [] });

async function loadMemory() {
  if (!isChat.value) return;
  const res = await window.api.buddyMemory?.().catch(() => null);
  memory.value = { dir: res?.dir || null, files: res?.files || [] };
}

function openMemoryFile(file) {
  if (memory.value.dir) store.sidePanelFile = `${memory.value.dir}/${file.name}`;
}

const lineCount = (text) => (text ? String(text).trimEnd().split('\n').length : 0);

function relTime(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '';
  const min = Math.round(ms / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

watch([tab, () => store.buddyMemoryRevision], ([t]) => {
  if (t === 'memory') loadMemory();
}, { immediate: true });
const shortOf = (p) => String(p || '').split('/').filter(Boolean).slice(-2).join('/');

watch([groupDir, tab], ([dir, t]) => {
  if (!dir) return;
  loadGroupCounts();
  if (t === 'group') loadGroupDocs();
}, { immediate: true });

const shortPath = computed(() =>
  projectPath.value.split('/').filter(Boolean).slice(-2).join('/')
);
const changedFiles = computed(() => detail.value?.changedFiles || []);
// .DS_Store and its friends never reach the list. They are not a decision
// anybody makes — see git-noise.js — and a row that is shown only to be
// struck through is worse than either showing it or not.
const untrackedFiles = computed(() => withoutNoise(detail.value?.untrackedFiles || []));
const hiddenNoise = computed(() => countNoise(detail.value?.untrackedFiles || []));
// What the tree's checkboxes currently include — see ChangeTree.vue.
const commitPaths = ref([]);
// Said on the button only when it differs from "everything".
const partialCommit = computed(() => commitPaths.value.length !== changedFiles.value.length);
const containers = computed(() => detail.value?.containers || []);
const commits = computed(() => detail.value?.commits || []);
const unpushedCommits = computed(() => detail.value?.unpushedCommits || []);
// One source for the button's state and the line of text beside it.
const push = computed(() => pushTarget(detail.value));
// `commits` is the last 15 regardless of push state, so drop the ones already
// listed above as unpushed instead of showing them twice.
const pushedCommits = computed(() => {
  const unpushed = new Set(unpushedCommits.value.map(c => c.hash));
  return commits.value.filter(c => !unpushed.has(c.hash));
});

// The basename is the part worth reading in a 380px column, so it is kept
// whole and only the directory is allowed to truncate.
function baseOf(p) {
  const i = p.lastIndexOf('/');
  return i === -1 ? p : p.slice(i + 1);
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

// ── Data ──────────────────────────────────────────────────────────
// get-project-detail runs every git and docker command with the given path as
// cwd, so a worktree path yields that worktree's own branch, diff and compose
// services. No extra plumbing needed.
function publish(det) {
  detail.value = det;
  // The rail beside the open session badges its buttons from this. The
  // assistant's panel has no detail to share, and must not clobber that one's.
  if (!isChat.value) store.sidePanelDetail = det;
}

async function load() {
  if (tab.value === 'tree') loadInstructions();
  const p = projectPath.value;
  if (!p || loading.value || isChat.value) return;
  loading.value = true;
  try {
    const det = await window.api.getProjectDetail(p);
    if (projectPath.value === p && det) publish(det);
  } catch {
    /* keep whatever we already had rather than blanking the panel */
  } finally {
    loading.value = false;
  }
}

async function reset(p) {
  publish(null);
  gitUser.value = { name: '', email: '' };
  if (!p || isChat.value) return;
  // Paint the cached git state first so opening the panel is not a blank flash.
  const cached = await window.api.getProjectGitCache(p).catch(() => null);
  if (cached && projectPath.value === p) publish(cached);
  load();
  // Read per-repo, not once globally: a worktree or a repo-local user.email
  // override is exactly the case worth surfacing before you commit.
  const info = await window.api.getGitUserInfo(p).catch(() => null);
  if (info?.ok && projectPath.value === p) {
    gitUser.value = { name: info.name || '', email: info.email || '' };
  }
}

// Two refreshes, deliberately different in weight.
//
// The full one — get-project-detail — runs the log, tags, worktrees and
// `docker compose ps`, and broadcasts projects-changed, which re-renders the
// whole sidebar. It runs on open, on project change, on an explicit refresh,
// and once each time the CLI stops working, which is exactly when the working
// tree has just stopped moving. ('requires_action' counts: a permission prompt
// for an Edit means the previous edits have already landed.)
//
// The light one is a single `git diff --numstat` with no broadcast, on a timer
// while the panel is open. Edits land throughout a turn, not only at the end
// of it, and a changed-files list that only moves when the turn does is stale
// for most of the time you are looking at it.

const CHANGES_POLL_MS = 15000;
let changesTimer = null;

/** The working tree only, folded into whatever the full read last produced. */
async function pollChanges() {
  const p = projectPath.value;
  if (!p || loading.value || isChat.value) return;
  const changes = await window.api.getProjectChanges?.(p).catch(() => null);
  if (!changes || projectPath.value !== p || !detail.value) return;
  publish({ ...detail.value, ...changes });
}

// The same, when main read it because of what a session did — git-refresh.js.
let offGit = null;
onMounted(() => {
  offGit = window.api.onProjectGitChanged?.((path, changes) => {
    if (path === projectPath.value && detail.value && !isChat.value) publish({ ...detail.value, ...changes });
    if (groupProjects.value.includes(path)) loadGroupCounts();
  });
});
onBeforeUnmount(() => offGit?.());

function startPolling() {
  stopPolling();
  changesTimer = setInterval(pollChanges, CHANGES_POLL_MS);
}

function stopPolling() {
  if (changesTimer) { clearInterval(changesTimer); changesTimer = null; }
}
const sessionState = computed(() =>
  store.sessionBusyState.get(sessionId.value) ? 'running' : 'idle'
);
watch(sessionState, (now, before) => { if (before === 'running' && now !== 'running') load(); });

// Switching sessions re-scopes the panel in place; the pane the user chose
// stays open. That is the whole point of keeping the tab in the store rather
// than in this component.
watch(projectPath, (p) => {
  // A half-typed message belongs to the project it was written for.
  activeDiff.value = null;
  commitMessage.value = '';
  reset(p);
  startShell();
});

// ── Scratch shell ─────────────────────────────────────────────────
// Created here, destroyed on unmount and whenever the project path changes.
// terminal-manager.js owns the xterm/PTY details; main.js reaps a stray
// ephemeral PTY if a renderer reload skipped our teardown.
function startShell() {
  // One scratch shell exists app-wide (terminal-manager.js), and it belongs to
  // the session panel. The assistant's panel has no shell pane and must not
  // tear that one down by mounting.
  if (isChat.value) return;
  shellReady.value = false;
  window.destroyPanelTerminal?.();
  return ensureShell();
}

// xterm measures its character box the moment it is opened, so it must never
// be created inside a display:none host — the cell size comes out wrong and
// the shell renders a handful of columns wide. If another pane is showing,
// wait until the shell one is selected.
async function ensureShell() {
  const p = projectPath.value;
  if (!p || shellReady.value || tab.value !== 'shell' || isChat.value) return;
  await nextTick();
  const host = shellHostRef.value;
  if (!host || !host.offsetParent) return;
  host.innerHTML = '';
  const entry = await window.createPanelTerminal?.(host, p);
  if (entry) shellReady.value = true;
}

function focusShell() { window.focusPanelTerminal?.(); }

// ── Diff overlay ──────────────────────────────────────────────────
const external = useExternalEditor(projectPath);

const diffIndex = computed(() =>
  changedFiles.value.findIndex(f => f.file === activeDiff.value?.filePath)
);

/** The chosen editor, or the diff here. `here`: stepping stays in the open diff. */
async function openDiff(filePath, here = false) {
  if (loadingFile.value) return;
  loadingFile.value = filePath;
  try {
    if (external.editor && !here) {
      const error = await external.open(filePath);
      if (error) showGitMsg(error, true);
      return;
    }
    const res = await window.api.getFileDiff(projectPath.value, filePath);
    if (!res?.ok) { showGitMsg(res?.error || 'Could not read that file', true); return; }
    activeDiff.value = { filePath, oldContent: res.oldContent, newContent: res.newContent };
  } finally {
    loadingFile.value = null;
  }
}

function closeDiff() { activeDiff.value = null; }

const panelRef = ref(null);
// It covers the composer, so the keys must not go on landing there.
watch(() => !!activeDiff.value, (open) => {
  if (open) nextTick(() => panelRef.value?.focus({ preventScroll: true }));
});
function onEscape(event) {
  if (!activeDiff.value) return;
  event.stopPropagation();
  closeDiff();
}

// A file picked on a "changed files" card — see reviewInSidePanel. What is
// already committed, or outside this working tree, has no diff here: the file
// itself is shown instead. `immediate`, for the reason the file overlay's is.
watch(() => store.sidePanelReview, async (path) => {
  if (path === null || isChat.value) return;
  store.sidePanelReview = null;
  if (!path) {
    // The list, from under whatever was open over it.
    closeDiff();
    closeFile();
    changesView.value = 'files';
    return;
  }
  const inside = root => path.startsWith(`${root.replace(/\/$/, '')}/`);
  if (isGroup.value) {
    const owner = groupProjects.value.find(inside);
    // Changing project clears both overlays, so that has to be over first.
    if (owner) { scopeTo(owner); await nextTick(); }
  }
  const root = projectPath.value;
  const changes = inside(root) ? await window.api.getProjectChanges(root).catch(() => null) : null;
  if (projectPath.value !== root) return;
  const rel = path.slice(root.replace(/\/$/, '').length + 1);
  if (changes?.changedFiles.some(f => f.file === rel)) openDiff(rel);
  else store.sidePanelFile = path;
}, { immediate: true });

// ── File overlay ──────────────────────────────────────────────────
//
// A file someone clicked in the conversation. Read-only: this is a reference
// while you read, and the Projects tab already owns editing — it has the tree,
// the save button and the modified marker. The button in the header hands the
// file over to it rather than growing a second editor here.

const viewedFile = computed(() => store.sidePanelFile);
const fileError = ref('');
const fileHostRef = ref(null);
let fileView = null;

function destroyFileView() {
  if (!fileView) return;
  try { fileView.destroy?.(); } catch {}
  fileView = null;
}

function closeFile() { store.sidePanelFile = null; }

/** The path relative to this session's project, when the file is inside it. */
const editableRelPath = computed(() => {
  const file = viewedFile.value;
  const root = projectPath.value.replace(/\/$/, '');
  if (!file || !root || !file.startsWith(`${root}/`)) return '';
  return file.slice(root.length + 1);
});

function editInProjects() {
  const rel = editableRelPath.value;
  if (!rel) return;
  window.__sb?.openProjectFile?.(projectPath.value, rel);
}

/**
 * The host element, once it exists.
 *
 * CodeMirror measures its character box on creation, so it must be built into
 * an element that is really in the document. On a fresh mount — which is what
 * opening a file from a closed panel does — the ref can still be empty on the
 * tick after the read comes back, and building into nothing left the panel
 * showing its header over an empty pane.
 */
async function fileHost() {
  for (let i = 0; i < 3; i++) {
    await nextTick();
    if (fileHostRef.value) return fileHostRef.value;
  }
  return null;
}

// `immediate`, because clicking a file in a *closed* panel sets the path and
// then opens the panel: this component mounts with the value already in place,
// and a lazy watcher has nothing left to fire on. That was the intermittent
// blank pane — it only ever worked when the panel happened to be open already.
watch(viewedFile, async (file) => {
  destroyFileView();
  fileError.value = '';
  if (!file) return;
  // Two overlays would stack; the newer one wins.
  activeDiff.value = null;
  const res = await window.api.readFileForPanel(file).catch(() => null);
  if (store.sidePanelFile !== file) return;          // clicked past it already
  if (!res?.ok) { fileError.value = res?.error || 'Could not read that file'; return; }
  const el = await fileHost();
  if (!el || store.sidePanelFile !== file) return;
  el.innerHTML = '';
  // The same read-only CodeMirror the Projects tab and the MCP panel use, so
  // the syntax highlighting cannot differ between the three places.
  fileView = window.createReadOnlyViewer?.(el, res.content, file, { wrap: isProse(file) });
}, { immediate: true });

/** Notes and docs — read as text, so they wrap in a pane this narrow. */
function isProse(file) {
  return /\.(md|markdown|mdx|txt|rst)$/i.test(String(file || ''));
}

// A file belongs to the project it was opened from; switching sessions to
// another project leaves a path that means nothing here.
watch(projectPath, () => { store.sidePanelFile = null; });

// Opening a diff closes the file, the same way opening a file closes the diff.
watch(activeDiff, (diff) => { if (diff) store.sidePanelFile = null; });

function stepDiff(delta) {
  const next = changedFiles.value[diffIndex.value + delta];
  if (next) openDiff(next.file, true);
}

// CodeMirror measures on open, so it is built after the host is in the DOM and
// torn down whenever the overlay or its mode changes.
watch([activeDiff, diffMode], async ([diff]) => {
  if (diffView) {
    try { typeof diffView.destroy === 'function' ? diffView.destroy() : diffView.a?.destroy(); } catch {}
    diffView = null;
  }
  if (!diff) return;
  await nextTick();
  const el = diffHostRef.value;
  if (!el) return;
  el.innerHTML = '';
  diffView = createDiffView(el, diff);
});

// A file that stopped being dirty — committed, or reverted — has no diff left
// to show, so drop the overlay rather than leave a stale one up.
watch(changedFiles, (files) => {
  const open = activeDiff.value?.filePath;
  if (open && !files.some(f => f.file === open)) activeDiff.value = null;
});

// ── Commit ────────────────────────────────────────────────────────
function showGitMsg(text, isError = false) {
  gitMsg.value = text;
  gitMsgError.value = isError;
  clearTimeout(gitMsgTimer);
  gitMsgTimer = setTimeout(() => { gitMsg.value = ''; }, 4000);
}

async function generateCommitMsg(style = 'short') {
  generating.value = true;
  gitBusy.value = true;
  try {
    const res = await window.api.gitGenerateCommitMsg(projectPath.value, style);
    if (res?.ok) commitMessage.value = res.message;
    else showGitMsg(res?.error || 'Generation failed', true);
  } finally {
    generating.value = false;
    gitBusy.value = false;
  }
}

async function doCommit() {
  const message = commitMessage.value.trim();
  if (!message) return;
  gitBusy.value = true;
  try {
    // The boxes in the tree decide. Everything is checked unless it was
    // unchecked, so the usual case sends the whole list.
    //
    // Copied flat before it crosses IPC: a ref holding an array hands back a
    // reactive Proxy, and the structured clone behind ipcRenderer.invoke cannot
    // serialise one — "An object could not be cloned", and no commit.
    const res = await window.api.gitCommit(projectPath.value, message, [...commitPaths.value]);
    if (res?.ok) {
      showGitMsg('Committed');
      commitMessage.value = '';
      activeDiff.value = null;
      await load();
    } else {
      showGitMsg(res?.error || 'Commit failed', true);
    }
  } finally {
    gitBusy.value = false;
  }
}

// Track files git does not know about yet. The list they came from is the
// panel's own, so this can only ever name something it just drew.
async function doGitAdd(paths) {
  if (!paths?.length || gitBusy.value) return;
  gitBusy.value = true;
  showGitMsg(paths.length === 1 ? `Adding ${paths[0]}…` : `Adding ${paths.length} files…`);
  try {
    const res = await window.api.gitAdd(projectPath.value, paths);
    if (res?.ok) { showGitMsg(paths.length === 1 ? 'Added' : `Added ${paths.length} files`); await load(); }
    else showGitMsg(res?.error || 'Add failed', true);
  } finally {
    gitBusy.value = false;
  }
}

async function doPush() {
  confirmPush.value = false;
  gitBusy.value = true;
  showGitMsg('Pushing…');
  // Whatever the last push offered belongs to the last push.
  pushLink.value = null;
  try {
    const res = await window.api.gitPush(projectPath.value);
    if (res?.ok) {
      showGitMsg('Pushed');
      pushLink.value = res.link || null;
      await load();
    } else showGitMsg(res?.error || 'Push failed', true);
  } finally {
    gitBusy.value = false;
  }
}

// An armed Push must not survive the thing it was armed for.
watch([projectPath, changesView, tab], () => { confirmPush.value = false; });

// Selecting a pane changes what is on screen but not the panel's width, so the
// session terminal does not move. The scratch shell does need a fit, since it
// was measured while hidden or has never been created.
watch(tab, (next) => {
  if (next === 'shell') {
    ensureShell().then(() => requestAnimationFrame(() => window._refitOpenTerminals?.()));
  }
});

// ── TODOs and plans ───────────────────────────────────────────────
// Notes live in the account's Claude home and name the projects they relate
// to; plans live there too but record nothing, so main.js works out which
// projects each one mentions. Both are read here rather than shared with the
// Plans tab: that tab is account-wide, this pane is one project's slice.
const notes = ref([]);
const plans = ref([]);
const allPlans = ref(false);
const today = useToday();

// A note written or re-dated elsewhere — Buddy, the Plans tab, the editor —
// shows here without leaving the pane and coming back.
watch(() => store.notesRevision, () => { if (tab.value === 'todos') loadDocs(); });

// The assistant's list is the whole account's — it is the one place that looks
// across every project, which is what it is asked about.
const projectNotes = computed(() => (isChat.value
  ? notes.value
  : notes.value.filter(n => (n.projects || []).includes(projectPath.value))));

// Archived ones are out of the pane until asked for, then after the rest.
const showArchivedNotes = ref(false);
const liveProjectNotes = computed(() => projectNotes.value.filter(n => !n.archived));
const archivedProjectNotes = computed(() => projectNotes.value.filter(n => n.archived));
const shownProjectNotes = computed(() => (showArchivedNotes.value
  ? [...liveProjectNotes.value, ...archivedProjectNotes.value]
  : liveProjectNotes.value));

const visiblePlans = computed(() => ((allPlans.value || isChat.value)
  ? plans.value
  : plans.value.filter(p => (p.projects || []).includes(projectPath.value))));

async function loadDocs() {
  const [noteList, planList] = await Promise.all([
    window.api.getNotes().catch(() => []),
    window.api.getPlans().catch(() => []),
  ]);
  notes.value = noteList || [];
  plans.value = planList || [];
}

const creatingNote = ref(false);
const newNoteTitle = ref('');
const newNoteInput = ref(null);

async function toggleNewNote() {
  creatingNote.value = !creatingNote.value;
  if (!creatingNote.value) return;
  newNoteTitle.value = '';
  await nextTick();
  newNoteInput.value?.focus();
}

async function createNote() {
  const title = newNoteTitle.value.trim();
  if (!title) return;
  const res = await window.api.createNote({ title, projects: isChat.value ? [] : [projectPath.value] });
  creatingNote.value = false;
  newNoteTitle.value = '';
  await loadDocs();
  window.vuePlans?.refreshNotes?.();
  if (res?.ok) {
    const created = notes.value.find(n => n.filename === res.filename);
    // Straight into the editor: a note created from a title is empty, and the
    // reason for creating it is the thing you were about to write.
    if (created) editNote(created);
  }
}

// ── The panel's own Markdown editor ───────────────────────────────
// Notes and plans are both Markdown in the account's Claude home, and both are
// things you want to change *while* reading a session — which is the whole
// argument for the side panel. The main view is one click away for anything
// that deserves the width.
const editingDoc = ref(null);
// Which session the editor was opened beside, so switching sessions can put it
// away — the note belongs to that session's project, not to the next one.
let editingDocSession = null;
const docOriginal = ref('');
const docSaving = ref(false);
const docError = ref('');
const docSavedNote = ref('');
const docHostRef = ref(null);
const docDirty = ref(false);
let docView = null;

function docText() {
  return docView ? docView.state.doc.toString() : (editingDoc.value?.content ?? '');
}

// CodeMirror owns the text, so "changed" is a comparison, not a bound value.
// Cheap: these documents are notes and plans, tens of kilobytes at worst.
function checkDirty() {
  docDirty.value = !!editingDoc.value && docText() !== docOriginal.value;
}

function destroyDocView() {
  if (!docView) return;
  docView.destroy();
  docView = null;
}

async function mountDocView(content, filename) {
  await nextTick();
  const host = docHostRef.value;
  if (!host) return;
  destroyDocView();
  host.replaceChildren();
  // Same factory the main Markdown pane and the Projects tab use, so a note
  // is highlighted, foldable and searchable in both places rather than being
  // a plain box here and an editor there.
  docView = window.createEditableViewer?.(host, content, filename, { wrap: true }) || null;
  if (!docView) return;
  docView.focus();
  // CodeMirror's own Mod-S binding fires this rather than a keydown we could
  // catch — see cmSaveKeymap in codemirror-setup.js.
  host.addEventListener('cm-save', saveDoc);
  for (const event of ['input', 'keyup', 'paste', 'cut']) {
    host.addEventListener(event, checkDirty);
  }
}

async function openDoc(kind, doc, read) {
  const result = await read();
  // read-plan reports a failure as an empty path rather than an error, so the
  // path is what decides here — an editor with nowhere to save to is worse
  // than a message.
  if (!result || result.error || result.ok === false || !result.filePath) {
    docError.value = result?.error || 'Could not open the file.';
    return;
  }
  editingDoc.value = {
    kind,
    filename: doc.filename,
    filePath: result.filePath,
    title: doc.title || doc.filename,
    content: result.content,
    source: doc,
  };
  docOriginal.value = result.content;
  editingDocSession = sessionId.value;
  docError.value = '';
  docSavedNote.value = '';
  docDirty.value = false;
  await mountDocView(result.content, doc.filename);
}

function editNote(note) {
  return openDoc('note', note, () => window.api.readNote(note.filename));
}

const workLinksRef = ref(null);
const memberLinksRef = ref(null);
/** A group's project may have a label and links of its own, from sessions of its own. */
const memberHasWork = computed(() => {
  const tree = (store.allProjects || []).find(p => p.projectPath === projectPath.value)?.tree;
  return !!tree && (!!tree.alias || workRows(tree, { base: store.taskBaseUrl, gitlab: store.gitlabBaseUrl }).length > 0);
});

/** The project's CLAUDE.md files — project-instructions.js. */
const instructions = ref([]);

async function loadInstructions() {
  const p = projectPath.value;
  const list = p && props.scope !== 'chat' ? await window.api.projectInstructions(p).catch(() => []) : [];
  if (projectPath.value === p) instructions.value = list || [];
}

watch([tab, projectPath], () => { if (tab.value === 'tree') loadInstructions(); }, { immediate: true });

function editInstructions(file) {
  const project = projectPath.value;
  return openDoc('instructions', { filename: file.name, title: file.name, scope: file.scope, project },
    () => window.api.readProjectInstructions(project, file.scope));
}

function editPlan(plan) {
  return openDoc('plan', plan, () => window.api.readPlan(plan.filename));
}

async function saveDoc() {
  const doc = editingDoc.value;
  if (!doc || docSaving.value) return;
  const content = docText();
  if (content === docOriginal.value) { docDirty.value = false; return; }
  docSaving.value = true;
  docError.value = '';
  try {
    const res = doc.kind === 'note'
      ? await window.api.saveNote(doc.filePath, content)
      : doc.kind === 'instructions'
        ? await window.api.saveProjectInstructions(doc.source.project, doc.source.scope, content)
        : await window.api.savePlan(doc.filePath, content);
    if (!res?.ok) {
      docError.value = res?.error || 'Could not save.';
      return;
    }
    doc.content = content;
    docOriginal.value = content;
    docDirty.value = false;
    docSavedNote.value = 'Saved';
    // Ticking a box in here has to move the counts everywhere else.
    await (doc.kind === 'instructions' ? loadInstructions() : loadDocs());
    window.vuePlans?.refreshNotes?.();
  } finally {
    docSaving.value = false;
  }
}

function closeDoc() {
  if (docDirty.value && !confirm('Discard unsaved changes?')) return;
  destroyDocView();
  editingDoc.value = null;
  docOriginal.value = '';
  docError.value = '';
  docDirty.value = false;
}

// The same document, in the main Markdown pane — with the preview toggle and
// the width a long plan wants. Unsaved work goes with it rather than being
// silently dropped.
async function expandDoc() {
  const doc = editingDoc.value;
  if (!doc) return;
  if (docDirty.value) await saveDoc();
  if (docDirty.value) return;   // the save failed; docError says why
  destroyDocView();
  editingDoc.value = null;
  if (doc.kind === 'instructions') window.__sb?.openProjectFile?.(doc.source.project, doc.filename);
  else if (doc.kind === 'note') window.openNote?.(doc.source);
  else window.openPlan?.(doc.source);
}

// ⌘S arrives as CodeMirror's own `cm-save` event (see mountDocView); this is
// only the way out.
function onDocKey(event) {
  if (event.key === 'Escape') closeDoc();
}

function openNote(note) {
  destroyDocView();
  editingDoc.value = null;
  window.openNote?.(note);
}

function openPlan(plan) {
  destroyDocView();
  editingDoc.value = null;
  window.openPlan?.(plan);
}

async function toggleNoteTodo(note, todo) {
  const res = await window.api.toggleNoteTodo(note.filename, todo.index);
  if (!res?.ok) return;
  await loadDocs();
  window.vuePlans?.refreshNotes?.();
}

// A date, or null to clear it — the item's on its own line, the list's in the
// note's header. See todo-due.js.
async function setTodoDue(note, todo, due) {
  const res = await window.api.setNoteTodoDue(note.filename, todo.index, due);
  if (!res?.ok) return;
  await loadDocs();
  window.vuePlans?.refreshNotes?.();
}

async function archiveNote(note, archived) {
  const res = await window.api.setNoteArchived(note.filename, archived);
  if (!res?.ok) return;
  await loadDocs();
  window.vuePlans?.refreshNotes?.();
}

// The bar above the editor writes the file itself; unsaved text goes to disk
// first, so the header change does not land under an older copy of the note.
async function saveDocFirst() {
  if (docDirty.value) await saveDoc();
  return !docDirty.value;
}

// …and then the editor shows the file as it now is.
async function reloadDoc() {
  const doc = editingDoc.value;
  if (!doc || doc.kind !== 'note') return;
  const res = await window.api.readNote(doc.filename);
  if (!res?.ok || editingDoc.value !== doc) return;
  doc.content = res.content;
  docOriginal.value = res.content;
  docDirty.value = false;
  if (docView) docView.dispatch({ changes: { from: 0, to: docView.state.doc.length, insert: res.content } });
}

async function setNoteDue(note, due) {
  const res = await window.api.setNoteDue(note.filename, due);
  if (!res?.ok) return;
  await loadDocs();
  window.vuePlans?.refreshNotes?.();
}

// ── Background tasks ──────────────────────────────────────────────
//
// Sub-agents of the open session, polled for as long as the pane is showing.
//
// It used to poll only while the session was working, which meant the list
// stopped refreshing at the exact moment it had something new to say: the
// interval was cleared when the turn ended, so the agents that finished with it
// went on reading "running" until the tab was closed and opened again. An idle
// session can gain agents too — it is one prompt away from a turn, and that
// turn is usually started from this very window.
//
// Two cadences rather than one, because the two states move at different
// speeds: a working session spawns and finishes agents within seconds, an idle
// one changes only when something outside starts it.
const SUBAGENT_POLL_MS = 5000;
const SUBAGENT_IDLE_POLL_MS = 20000;
const subagents = ref([]);
let subagentTimer = null;

/** What runs at this moment, told by the session itself — session-tasks.js. */
const running = ref([]);
const commands = computed(() => running.value.filter(t => t.kind !== 'agent'));
const liveAgents = computed(() => new Map(running.value.filter(t => t.kind === 'agent').map(t => [t.id, t])));

const offTasks = window.api.onSdkTasksChanged?.((id, list) => {
  if (id !== sessionId.value) return;
  // One that has gone from here has written its end to its transcript.
  const ended = list.length < running.value.length;
  running.value = list;
  if (ended && tab.value === 'tasks') loadSubagents();
});
onBeforeUnmount(() => offTasks?.());

watch(sessionId, async (id) => {
  running.value = [];
  const list = id ? await window.api.sdkTasks(id).catch(() => []) : [];
  if (sessionId.value === id) running.value = list || [];
}, { immediate: true });

function stopTask(id, event) {
  event.currentTarget.disabled = true;
  window.api.sdkStopTask(sessionId.value, id);
}

// ── What a command has printed ────────────────────────────────────
//
// One at a time, read again while it is open: the CLI answers when asked and
// says nothing by itself.
const OUTPUT_POLL_MS = 2000;
const outputOf = ref('');
const outputText = ref('');
const outputRef = ref(null);
let outputTimer = null;

function toggleOutput(id) {
  outputText.value = '';
  outputOf.value = outputOf.value === id ? '' : id;
}

async function readOutput() {
  const id = outputOf.value;
  const res = await window.api.sdkTaskOutput(sessionId.value, id).catch(err => ({ ok: false, error: err.message }));
  if (outputOf.value !== id) return;
  const el = [outputRef.value].flat()[0];
  const atEnd = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  outputText.value = !res?.ok ? `Could not read the output: ${res?.error || 'no answer'}`
    : (res.value.truncated ? '…\n' : '') + (res.value.output || 'Nothing printed yet');
  if (!atEnd) return;
  await nextTick();
  const now = [outputRef.value].flat()[0];
  if (now) now.scrollTop = now.scrollHeight;
}

watch([outputOf, tab], () => {
  clearInterval(outputTimer);
  if (!outputOf.value || tab.value !== 'tasks') return;
  readOutput();
  outputTimer = setInterval(readOutput, OUTPUT_POLL_MS);
});
// Over, or of another session: there is no card left to show it in.
watch(commands, (list) => { if (!list.some(t => t.id === outputOf.value)) outputOf.value = ''; });
onBeforeUnmount(() => clearInterval(outputTimer));

async function loadSubagents() {
  const id = sessionId.value;
  if (!id) { subagents.value = []; return; }
  const list = await window.api.getSessionSubagents(id).catch(() => []);
  if (sessionId.value === id) subagents.value = list || [];
}

function openSubagent(agent) {
  window.openSubagentTranscript?.(sessionId.value, agent);
}

function agentWhen(agent) {
  const when = agent.updatedAt || agent.startedAt;
  if (!when) return '';
  return window.formatDate ? window.formatDate(new Date(when)) : new Date(when).toLocaleString();
}

// 842 · 12.4k · 1.2M — the way the CLI prints an agent's tokens.
function formatTokens(n) {
  if (!n) return '0';
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(1)}M`;
}

function tokenTitle(agent) {
  return `Context now: ${agent.tokens.toLocaleString()} tokens\nWritten so far: ${(agent.outputTokens || 0).toLocaleString()} output tokens`;
}

function formatBytes(n) {
  if (!n) return '0 B';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
  return (n / (1024 * 1024)).toFixed(1) + ' MB';
}

// An open editor belongs to the pane it was opened from and to the session it
// was opened beside. Leaving either one takes it away — after saving, because
// silently dropping something the user typed is not a trade worth making.
watch([tab, sessionId], async () => {
  if (!editingDoc.value) return;
  const home = editingDoc.value.kind === 'instructions' ? 'tree' : 'todos';
  if (tab.value === home && sessionId.value === editingDocSession) return;
  if (docDirty.value) await saveDoc();
  destroyDocView();
  editingDoc.value = null;
});

// ── Live updates ──────────────────────────────────────────────────
// While the pane is open, main.js watches the session's agents and its
// transcript and says when either moves; the list is re-read then, rather
// than on the poll below, which stays as the fallback where file watching is
// silent (a WSL account's share).
let watchedSession = '';

function watchAgents(id) {
  if (id === watchedSession) return;
  if (watchedSession) window.api.unwatchSubagents?.(watchedSession);
  watchedSession = id || '';
  if (watchedSession) window.api.watchSubagents?.(watchedSession);
}

// The session's process ending is the moment its agents stop being able to
// run — and nothing is written anywhere to say so. Re-read then.
watch(() => store.activePtyIds.has(sessionId.value), (live, was) => {
  if (was && !live && tab.value === 'tasks') loadSubagents();
});

const offSubagents = window.api.onSubagentsChanged?.((id) => {
  if (id && id === sessionId.value && tab.value === 'tasks') loadSubagents();
});

watch([tab, sessionId], () => watchAgents(tab.value === 'tasks' ? sessionId.value : ''), { immediate: true });

onBeforeUnmount(() => {
  watchAgents('');
  if (typeof offSubagents === 'function') offSubagents();
});

watch([tab, sessionId, sessionState], () => {
  clearInterval(subagentTimer);
  subagentTimer = null;
  if (tab.value === 'tasks') {
    // Immediately, because a turn that just ended is exactly when the list is
    // wrong — and then on the cadence that state deserves.
    loadSubagents();
    subagentTimer = setInterval(
      loadSubagents,
      sessionState.value === 'running' ? SUBAGENT_POLL_MS : SUBAGENT_IDLE_POLL_MS,
    );
  }
  if (tab.value === 'todos') loadDocs();
}, { immediate: true });

onBeforeUnmount(() => {
  clearInterval(subagentTimer);
  destroyDocView();
});

function close() { setSidePanelTab(null, props.scope); }

// ── Resize ────────────────────────────────────────────────────────
let fitRaf = 0;
function scheduleFit() {
  cancelAnimationFrame(fitRaf);
  // rAF runs after Vue has flushed the width onto #terminal-area, so the
  // terminals measure their final box.
  fitRaf = requestAnimationFrame(() => window._refitOpenTerminals?.());
}

function startDrag(e) {
  dragging.value = true;
  const startX = e.clientX;
  const startWidth = store.sidePanelWidth;
  const max = Math.max(MIN_WIDTH, Math.round(window.innerWidth * 0.7));

  const onMove = (ev) => {
    const next = Math.min(max, Math.max(MIN_WIDTH, startWidth + (startX - ev.clientX)));
    if (next === store.sidePanelWidth) return;
    store.sidePanelWidth = next;
    scheduleFit();
  };
  const onUp = () => {
    dragging.value = false;
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    localStorage.setItem(WIDTH_KEY, String(store.sidePanelWidth));
    scheduleFit();
  };

  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
  document.body.style.cursor = 'col-resize';
  document.body.style.userSelect = 'none';
}

function resetWidth() {
  store.sidePanelWidth = 380;
  localStorage.setItem(WIDTH_KEY, '380');
  scheduleFit();
}

onMounted(() => {
  reset(projectPath.value);
  startShell();
  startPolling();
});

onBeforeUnmount(() => {
  stopPolling();
  cancelAnimationFrame(fitRaf);
  clearTimeout(gitMsgTimer);
  if (diffView) {
    try { typeof diffView.destroy === 'function' ? diffView.destroy() : diffView.a?.destroy(); } catch {}
    diffView = null;
  }
  destroyFileView();
  if (!isChat.value) {
    window.destroyPanelTerminal?.();
    store.sidePanelDetail = null;
  }
  store.sidePanelFile = null;
});
</script>
