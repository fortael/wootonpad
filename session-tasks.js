// What a session has running at this moment: sub-agents and commands, in the
// foreground or behind it. Told on the SDK's stream, and only there.
//
//   task_started               one begins; a command is reported once it has run
//                              for a few seconds
//   task_progress              a sub-agent's next step, and what it has cost
//   task_updated               a change of state: moved to the background, ended
//   task_notification          it is over
//   background_tasks_changed   every one still running behind the turn
//
// Pure: sdk-session.js folds each message in as it comes.

const OVER = new Set(['completed', 'failed', 'killed', 'stopped']);

/**
 * @param {Map<string, object>} tasks  added to and taken from in place
 * @returns {boolean} whether there is something new to show
 */
function foldTask(tasks, message) {
  if (message?.type !== 'system') return false;
  const id = message.task_id;
  switch (message.subtype) {
    case 'task_started': {
      // Housekeeping, and an agent's own commands: the agent speaks for them.
      if (message.ambient || message.skip_transcript || message.parent_task_id) return false;
      const before = tasks.get(id);
      tasks.set(id, {
        id,
        toolUseId: message.tool_use_id || '',
        kind: message.task_type === 'local_agent' ? 'agent' : message.task_type === 'local_bash' ? 'command' : 'task',
        title: message.description || '',
        background: !!message.is_backgrounded,
        doing: '', tokens: before?.tokens || 0, toolUses: before?.toolUses || 0,
        startedAt: Date.now(),
      });
      return true;
    }
    case 'task_progress': {
      const task = tasks.get(id);
      if (!task) return false;
      // The model's own summary when there is one, else the step it is on.
      task.doing = message.summary || (message.description === task.title ? '' : message.description) || task.doing;
      task.tokens = message.usage?.total_tokens || task.tokens;
      task.toolUses = message.usage?.tool_uses || task.toolUses;
      return true;
    }
    case 'task_updated': {
      const task = tasks.get(id);
      if (!task) return false;
      if (OVER.has(message.patch?.status)) return tasks.delete(id);
      if (message.patch?.is_backgrounded === undefined) return false;
      task.background = message.patch.is_backgrounded;
      return true;
    }
    case 'task_notification':
      return tasks.delete(id);
    case 'background_tasks_changed': {
      // One that ended unseen — while the app was not listening — goes now.
      const alive = new Set((message.tasks || []).map(t => t.task_id));
      let changed = false;
      for (const task of [...tasks.values()]) {
        if (task.background && !alive.has(task.id)) changed = tasks.delete(task.id) || changed;
      }
      return changed;
    }
    default:
      return false;
  }
}

module.exports = { foldTask };
