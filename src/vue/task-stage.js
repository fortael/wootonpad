// task-stage.js — how far along a task is, by the name of its status.
//
// Jira sorts every status into three categories, and "in progress" takes in
// everything between the first commit and the release. Its name says more: work,
// a review or a test, done. The category decides only when the name says nothing.
//
// Read when it is drawn, not when it is kept, so a status seen long ago gets it
// too. Pure, no DOM.

// \b knows no Cyrillic, and a site's statuses are in its own language.
const word = source => new RegExp(`(?<![\\p{L}\\d])(?:${source})`, 'iu');
const END = '(?![\\p{L}\\d])';
const NOT = '(?<!(?:not|to be|не) )';

const DROPPED = word(`cancel|reject|declin|abandon|obsolete|duplicate|invalid|won.?t|wont${END}|отмен|отклон|дубл`);
const HELD = word(`block|on hold|hold${END}|paused?${END}|suspend|postpone|deferred|заблок|отлож|пауз`);
const TEST = word(`(?:re|auto)?-?test|qa${END}|uat${END}|тест`);
const REVIEW = word(`(?:re)?-?review|verif|validat|approval|acceptance|code check|ревью|провер|согласов|при[её]мк`);
const DOING = word(`dev(?!ic)|(?:in )?progress|in process${END}|processing|doing${END}|${NOT}started|in work|working|wip${END}|implement|coding|ongoing|active${END}|fixing|в работе|в процессе|разраб|делается`);
const DONE = word(`${NOT}(?:done|released|deployed|closed|resolved|completed?|finished|fixed|shipped|delivered|merged|live|processed|готово(?! к)|сделан|выполнен|выпущен|закрыт|реш[её]н|заверш)|in prod|on prod`);

const STAGES = {
  todo: { tone: 'todo', icon: 'circle-dashed' },
  held: { tone: 'todo', icon: 'circle-pause' },
  dropped: { tone: 'todo', icon: 'circle-x' },
  doing: { tone: 'doing', icon: 'hammer' },
  test: { tone: 'review', icon: 'flask-conical' },
  review: { tone: 'review', icon: 'eye' },
  done: { tone: 'done', icon: 'circle-check' },
};

/**
 * @param {{ text?: string, state?: string }|null} status  `state` is link-status.js's, from the category
 * @returns {{ tone: string, icon: string }}  the color's name, as in `is-<tone>`; both '' when nothing is known
 */
export function taskStage(status) {
  // "InProgress", "IN_PROGRESS" and "in-progress" are one name.
  const name = String(status?.text || '').replace(/(\p{Ll})(?=\p{Lu})/gu, '$1 ').replace(/[\s_-]+/g, ' ').trim();
  const state = status?.state || '';
  const done = DONE.test(name);
  if (DROPPED.test(name)) return STAGES.dropped;
  if (HELD.test(name)) return STAGES.held;
  // "Testing done" is a step behind it, unless Jira counts the task as done.
  if (done && state === 'done') return STAGES.done;
  if (TEST.test(name)) return STAGES.test;
  if (REVIEW.test(name)) return STAGES.review;
  if (DOING.test(name)) return STAGES.doing;
  if (done) return STAGES.done;
  return Object.hasOwn(STAGES, state) ? STAGES[state] : { tone: '', icon: '' };
}
