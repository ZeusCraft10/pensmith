// tests/hooks/guard.test.ts
//
// The guard is the PreToolUse hook on Claude's file tools. It keeps Write,
// Edit and NotebookEdit out of a paper's files, and keeps pensmith's worker
// agent inside its own work files: it may read its brief and write its one
// output file, and nothing else anywhere on disk. The one paper file the main
// session writes is the intake answers file, and that Write the guard approves.
// The one Read it approves is the main session's, of the skill's own reference
// files in the plugin.
//
// Every case runs the guard the plugin ships, plugin/dist/guard.mjs, as a
// process, with a hook input on stdin as Claude Code gives it. The inputs are
// the recordings in tests/fixtures/hook-payloads/ (its README.md says how
// each was made), filled with this test's own paths. No recording exists for
// most paths below, so those cases are built from a recording of the same
// tool and caller by changing its path (`at`), and each says so. A case that
// changes anything else is labelled `synthetic`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { copyFileSync, cpSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide, decideReferenceRead, namesReferenceFolder, resolveToolPath, type GuardCall, type ReferenceRead } from '../../hooks/guard-rules.js';
import { actionWorkDir, pensmithDataDir } from '../../bin/lib/paths.js';
import { openSessionLog } from '../../bin/lib/session-log.js';
import { makePipe, POSIX } from '../lib/named-pipe.js';
import { builtPluginFile } from '../lib/built-plugin.js';
import { runToolHook, toolDecision, type HookRun, type ToolDecision } from '../lib/hook.js';
import { hookPayload, withToolPath, type HookPayload } from '../lib/hook-payload.js';

const GUARD = { built: 'dist/guard.mjs' };
const TOKEN = '0123456789abcdef0123456789abcdef';
const OTHER_TOKEN = 'fedcba9876543210fedcba9876543210';
/**
 * Pensmith's session records folder, which is beside its locks in the user's data folder, outside every project.
 * Spelled out here and not asked of pensmithSessionsDir(): that is where the guard and the global session log
 * (bin/lib/session-log.ts) both read the folder from, so these tests hold the two of them to the name.
 */
const SESSIONS = path.join(pensmithDataDir(), 'sessions');
/** A file in that folder. */
const SESSION_RECORD = path.join(SESSIONS, 'abc.json');

/** Put a brief in the folder `dir`, as the engine does before it starts a worker. The folder is made if it is not there. */
function briefIn(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'BRIEF.md'), '# Request\n');
}

/** The recordings of the worker's write of its output file: the one most cases start from, and its two twins. */
const WORKER_WRITES = ['pretooluse-write-worker-output.json', 'pretooluse-write-worker-output.cc345.json', 'pretooluse-write-worker-output.ui.json'];

/** The folder of the file a recorded call names. */
const folderOf = (payload: HookPayload): string => path.dirname(String(payload.tool_input?.['file_path']));

/**
 * A project folder with a paper in it: a section, and a work folder for a section action and for a paper action,
 * each with its brief. The work folders the worker's recorded writes name are there too, each with its brief: the
 * engine had written it before the recorded worker was started.
 */
function project(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'pensmith-guard-'));
  mkdirSync(path.join(root, '.paper', 'sections', '01-intro'), { recursive: true });
  writeFileSync(path.join(root, '.paper', 'sections', '01-intro', 'DRAFT.md'), 'the draft\n');
  briefIn(path.join(root, '.paper', 'work', 'sections', '01-intro', TOKEN));
  briefIn(path.join(root, '.paper', 'work', 'paper', TOKEN));
  for (const file of WORKER_WRITES) briefIn(folderOf(hookPayload(file, { project: root })));
  writeFileSync(path.join(root, 'notes.txt'), 'mine\n');
  return root;
}

const run = (payload: HookPayload | string, opts: { cwd?: string } = {}): HookRun =>
  runToolHook(GUARD, typeof payload === 'string' ? payload : JSON.stringify(payload), opts);
const ask = (payload: HookPayload, opts: { cwd?: string } = {}): ToolDecision => toolDecision(run(payload, opts));

/** The guard refuses `payload` because it would change a paper's file. */
function denied(payload: HookPayload, what: string): void {
  const d = ask(payload);
  assert.equal(d.decision, 'deny', what);
  assert.match(d.reason, /pensmith's files change only through its own commands/, what);
}

/** `res` is a blocked call: exit 2, and one line for Claude that repeats nothing from the input (`root` is in every input). */
function assertBlocked(res: HookRun, root: string, what: string): void {
  assert.equal(res.status, 2, `${what}: exit 2 blocks a PreToolUse call`);
  assert.equal(res.stdout, '', what);
  assert.match(res.stderr, /pensmith guard: /, what);
  assert.ok(!res.stderr.includes(root), `${what}: the message repeats nothing from the input`);
}

/** The recording `file`, filled for the project folder `root`. */
const load = (root: string, file: string): HookPayload => hookPayload(file, { project: root });

/** The recordings, by caller and tool, filled for `root`. */
function recorded(root: string) {
  return {
    workerWrite: load(root, 'pretooluse-write-worker-output.json'),
    workerReadBrief: load(root, 'pretooluse-read-worker-brief.json'),
    workerReadOutside: load(root, 'pretooluse-read-worker-outside.json'),
    mainRead: load(root, 'pretooluse-read-main.json'),
    mainWriteDraft: load(root, 'pretooluse-write-main-draft.json'),
    mainEditOutline: load(root, 'pretooluse-edit-main-outline.json'),
    mainNotebookEdit: load(root, 'pretooluse-notebookedit-main.json'),
    mainWriteAnswers: load(root, 'pretooluse-write-main-answers.json'),
    mainWriteOutside: load(root, 'pretooluse-write-main-outside-paper.json'),
  };
}

/** synthetic: a main-session recording as another plugin's or a built-in subagent would send it (a subagent's call adds these two keys). */
const asOtherAgent = (payload: HookPayload): HookPayload => ({ ...payload, agent_id: 'a0000000000000002', agent_type: 'general-purpose' });

const sectionWork = (root: string, ...rest: string[]): string => path.join(root, '.paper', 'work', 'sections', '01-intro', ...rest);
const paperWork = (root: string, ...rest: string[]): string => path.join(root, '.paper', 'work', 'paper', ...rest);

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

test('a worker agent may write its own output file: both names, for a section and for the paper', () => {
  const root = project();
  const r = recorded(root);
  // As recorded: OUTPUT.json in a section action's folder.
  const asRecorded = ask(r.workerWrite);
  assert.equal(asRecorded.decision, 'allow', asRecorded.reason);
  // Built from that recording by changing the path. Each folder holds its brief.
  briefIn(path.join(root, '.paper', 'work', 'sections', '03b-related-work', OTHER_TOKEN));
  for (const name of ['OUTPUT.json', 'OUTPUT-2.json']) {
    for (const file of [sectionWork(root, TOKEN, name), paperWork(root, TOKEN, name), path.join(root, '.paper', 'work', 'sections', '03b-related-work', OTHER_TOKEN, name)]) {
      assert.equal(ask(withToolPath(r.workerWrite, file)).decision, 'allow', file);
    }
  }
});

test('the worker\'s output file is approved only in a work folder that already holds a brief, which the engine writes first', () => {
  // The path's shape alone would let a worker that was given a wrong path make a .paper/work/ tree in a folder that
  // holds no paper. The engine writes BRIEF.md into a work folder before it starts the worker, so a folder without
  // one is not a folder the engine made.
  const root = project();
  const r = recorded(root);
  const refused = (file: string, what: string): void => {
    const d = ask(withToolPath(r.workerWrite, file));
    assert.equal(d.decision, 'deny', `${what}: ${file}`);
    assert.match(d.reason, /only its own output file/, what);
  };
  // A token folder that is there and holds no brief, and one that nobody made.
  mkdirSync(sectionWork(root, OTHER_TOKEN));
  for (const name of ['OUTPUT.json', 'OUTPUT-2.json']) {
    refused(sectionWork(root, OTHER_TOKEN, name), 'a work folder with no brief');
    refused(paperWork(root, OTHER_TOKEN, name), 'a work folder that does not exist');
  }
  // A brief that is a link is not one the engine wrote: to a file, to the brief of another action, to nothing.
  for (const to of [path.join(root, 'notes.txt'), sectionWork(root, TOKEN, 'BRIEF.md'), path.join(root, 'missing.md')]) {
    const dir = sectionWork(root, randomBytes(16).toString('hex'));
    mkdirSync(dir);
    symlinkSync(to, path.join(dir, 'BRIEF.md'));
    refused(path.join(dir, 'OUTPUT.json'), 'a brief that is a link');
  }
  // Nor is a folder of that name, or a brief under another name.
  mkdirSync(path.join(paperWork(root, OTHER_TOKEN), 'BRIEF.md'), { recursive: true });
  refused(paperWork(root, OTHER_TOKEN, 'OUTPUT.json'), 'a folder named BRIEF.md');
  const misnamed = sectionWork(root, randomBytes(16).toString('hex'));
  mkdirSync(misnamed);
  writeFileSync(path.join(misnamed, 'BRIEF.txt'), '# Request\n');
  refused(path.join(misnamed, 'OUTPUT.json'), 'a brief under another name');
  // A brief that is a regular file: the write is approved, as before.
  writeFileSync(sectionWork(root, OTHER_TOKEN, 'BRIEF.md'), '# Request\n');
  for (const name of ['OUTPUT.json', 'OUTPUT-2.json']) {
    assert.equal(ask(withToolPath(r.workerWrite, sectionWork(root, OTHER_TOKEN, name))).decision, 'allow', name);
  }
  // In a folder that holds no paper the shape approves nothing, under any spelling of .paper, and asking makes nothing.
  const bare = mkdtempSync(path.join(tmpdir(), 'pensmith-guard-bare-'));
  const b = recorded(bare);
  assert.equal(ask(b.workerWrite).decision, 'deny', 'the recorded write, in a folder with no paper');
  assert.equal(ask(withToolPath(b.workerWrite, path.join(bare, '.PAPER', 'work', 'paper', TOKEN, 'OUTPUT.json'))).decision, 'deny', 'under a folder spelled .PAPER');
  assert.deepEqual(readdirSync(bare), []);
});

test('the folder the engine gives an action is one the guard knows: the worker writes its output there and reads its brief', () => {
  // The engine builds an action's work folder and the guard reads a path's shape. If the two came to differ, in the
  // token's length or in a folder's name, the worker's one write would be refused and no step that needs it would end.
  const root = project();
  const r = recorded(root);
  const place = { sep: path.sep, sessionsDir: null, foldsCase: false };
  for (const section of [null, '02-methods']) {
    const dir = actionWorkDir(OTHER_TOKEN, section, root);
    mkdirSync(dir, { recursive: true });
    const brief = path.join(dir, 'BRIEF.md');
    const output = path.join(dir, 'OUTPUT.json');
    writeFileSync(brief, '# Request\n');
    // The rule itself, told that the folder holds its brief.
    assert.equal(decide({ tool: 'write', caller: 'pensmith', brief: true, ownFile: false, ...resolveToolPath(output) }, place).decision, 'allow', output);
    assert.equal(decide({ tool: 'read', caller: 'pensmith', brief: true, ownFile: false, ...resolveToolPath(brief) }, place).decision, 'none', brief);
    // The guard the plugin ships, asked with the worker's recordings by changing the path.
    assert.equal(ask(withToolPath(r.workerWrite, output)).decision, 'allow', output);
    assert.deepEqual(ask(withToolPath(r.workerReadBrief, brief)), { decision: 'none', reason: '' }, brief);
  }
});

test('a worker agent may write nothing else, anywhere on disk', () => {
  const root = project();
  const r = recorded(root);
  const home = mkdtempSync(path.join(tmpdir(), 'pensmith-guard-home-'));
  // Each built from the worker's recorded Write by changing the path.
  const targets = [
    // A git hook or a shell profile is what text in a source would aim for.
    path.join(root, '.git', 'hooks', 'pre-commit'),
    path.join(home, '.bashrc'),
    path.join(root, 'notes.txt'),
    path.join(root, 'new-file.txt'),
    // The paper's own files.
    path.join(root, '.paper', 'sections', '01-intro', 'DRAFT.md'),
    path.join(root, '.paper', 'sections', '01-intro', 'VERIFICATION.json'),
    path.join(root, '.paper', 'ACTIONS.log'),
    path.join(root, '.paper', 'gates', 'outline.json'),
    // Its own work folder, but not its output file.
    sectionWork(root, TOKEN, 'BRIEF.md'),
    sectionWork(root, TOKEN, 'ANSWERS.json'),
    sectionWork(root, TOKEN, 'SHOW.md'),
    sectionWork(root, TOKEN, 'OUTPUT-3.json'),
    sectionWork(root, TOKEN, 'OUTPUT.md'),
    // Every role answers in one JSON file, so a text answer is not an output file.
    sectionWork(root, TOKEN, 'OUTPUT.txt'),
    sectionWork(root, TOKEN, 'OUTPUT-2.txt'),
    paperWork(root, TOKEN, 'OUTPUT.txt'),
    sectionWork(root, TOKEN, 'OUTPUT.json.bak'),
    sectionWork(root, TOKEN, 'output.JSON'),
    sectionWork(root, TOKEN, 'sub', 'OUTPUT.json'),
    // A work folder inside a work folder is not one, also when it repeats the names that led to the first.
    paperWork(root, TOKEN, TOKEN, 'OUTPUT.json'),
    sectionWork(root, TOKEN, '01-intro', TOKEN, 'OUTPUT.json'),
    sectionWork(root, TOKEN, OTHER_TOKEN, 'OUTPUT.json'),
    // A folder that is not one action's: no token, a short one, one in capitals, one level too few or too many.
    sectionWork(root, 'OUTPUT.json'),
    sectionWork(root, 'abc123', 'OUTPUT.json'),
    sectionWork(root, OTHER_TOKEN.toUpperCase(), 'OUTPUT.json'),
    paperWork(root, 'OUTPUT.json'),
    paperWork(root, '01-intro', OTHER_TOKEN, 'OUTPUT.json'),
    path.join(root, '.paper', 'work', OTHER_TOKEN, 'OUTPUT.json'),
    path.join(root, '.paper', 'work', 'sections', 'Not A Section', OTHER_TOKEN, 'OUTPUT.json'),
    path.join(root, '.paper', 'work', 'other', OTHER_TOKEN, 'OUTPUT.json'),
    // The shape, but not under a work folder of a .paper folder.
    path.join(root, 'work', 'paper', OTHER_TOKEN, 'OUTPUT.json'),
    path.join(root, '.paper', 'sections', 'work', 'paper', OTHER_TOKEN, 'OUTPUT.json'),
  ];
  for (const file of targets) {
    // A brief beside each, so that no refusal here rests on a missing one: each is for the name or the place.
    briefIn(path.dirname(file));
    const d = ask(withToolPath(r.workerWrite, file));
    assert.equal(d.decision, 'deny', file);
    assert.match(d.reason, /only its own output file/, file);
  }
});

/** The guard prints nothing for `payload`: Claude Code's own permissions decide the call. */
function leftAlone(payload: HookPayload, what: string): void {
  assert.deepEqual(ask(payload), { decision: 'none', reason: '' }, what);
}

test('the main session\'s Write of the intake answers file is approved, so the user is not asked to allow their own answers being saved', () => {
  const root = project();
  const r = recorded(root);
  // As recorded: ANSWERS.json in a paper-level work folder, by the main session with Write. The engine puts no file
  // in that folder before it asks, so the approval rests on the path's shape alone: here there is a brief beside it,
  // and in the other folder there is nothing at all.
  const asRecorded = ask(r.mainWriteAnswers);
  assert.equal(asRecorded.decision, 'allow', asRecorded.reason);
  assert.match(asRecorded.reason, /intake answers/);
  assert.equal(ask(withToolPath(r.mainWriteAnswers, paperWork(root, OTHER_TOKEN, 'ANSWERS.json'))).decision, 'allow');
  // Written again after `submit` refused it: the file is there, and is a file of its own.
  writeFileSync(paperWork(root, TOKEN, 'ANSWERS.json'), '{}\n');
  assert.equal(ask(r.mainWriteAnswers).decision, 'allow');
});

test('an agent that is not pensmith\'s gets no decision for the answers file, and a worker agent is refused it', () => {
  const root = project();
  const r = recorded(root);
  leftAlone(asOtherAgent(r.mainWriteAnswers), 'another agent');
  // Built from the worker's recorded Write by changing the path.
  assert.equal(ask(withToolPath(r.workerWrite, paperWork(root, TOKEN, 'ANSWERS.json'))).decision, 'deny');
});

test('synthetic: the caller is the main session only when the input names no agent at all', () => {
  // Claude Code sends no agent keys for the main session. Anything else in their place is not what the approval
  // names, so it gets no decision, as every caller but a worker agent did before there was an approval.
  const root = project();
  const r = recorded(root);
  assert.ok(!('agent_type' in r.mainWriteAnswers) && !('agent_id' in r.mainWriteAnswers), 'the recording of the main session names no agent');
  for (const agent_type of [7, 0, null, {}, [], ['pensmith:worker'], true, false, '', 'general-purpose', 'pensmith', 'Pensmith:worker']) {
    leftAlone({ ...r.mainWriteAnswers, agent_type }, `agent_type: ${JSON.stringify(agent_type)}`);
    leftAlone({ ...r.mainWriteAnswers, agent_type, agent_id: 'a0000000000000002' }, `agent_type: ${JSON.stringify(agent_type)} with an agent_id`);
  }
  // An agent_id with no type is a subagent that did not say what it is.
  for (const agent_id of ['a0000000000000002', '', null]) leftAlone({ ...r.mainWriteAnswers, agent_id }, `agent_id: ${JSON.stringify(agent_id)}`);
});

test('only a Write of the answers file is approved: an edit of it gets no decision', () => {
  const root = project();
  const r = recorded(root);
  const file = paperWork(root, TOKEN, 'ANSWERS.json');
  // Built from the recorded Edit and NotebookEdit by changing the path; synthetic: MultiEdit, which 2.1.341 has not.
  leftAlone(withToolPath(r.mainEditOutline, file), 'Edit');
  leftAlone(withToolPath(r.mainNotebookEdit, file), 'NotebookEdit');
  leftAlone({ ...withToolPath(r.mainEditOutline, file), tool_name: 'MultiEdit' }, 'MultiEdit');
  // synthetic: a Write that carries a notebook's path key as well is no Write as Claude Code sends one.
  leftAlone({ ...r.mainWriteAnswers, tool_input: { ...r.mainWriteAnswers.tool_input, notebook_path: file } }, 'a Write with notebook_path');
});

test('the answers file is approved only where what stands there is a file of its own, or nothing', () => {
  const root = project();
  const r = recorded(root);
  // A second name for one of the user's files: writing it would change that file.
  linkSync(path.join(root, 'notes.txt'), paperWork(root, TOKEN, 'ANSWERS.json'));
  leftAlone(r.mainWriteAnswers, 'a hard link');
  // A folder of that name.
  mkdirSync(paperWork(root, OTHER_TOKEN, 'ANSWERS.json'), { recursive: true });
  leftAlone(withToolPath(r.mainWriteAnswers, paperWork(root, OTHER_TOKEN, 'ANSWERS.json')), 'a folder');
});

test('no file tool of the main session or of another agent changes anything else under .paper/', () => {
  const root = project();
  const r = recorded(root);
  // As recorded: Write of a draft, Edit of the outline, NotebookEdit (whose path is in notebook_path).
  denied(r.mainWriteDraft, 'Write of a section draft');
  denied(r.mainEditOutline, 'Edit of the outline');
  assert.equal(typeof r.mainNotebookEdit.tool_input?.['notebook_path'], 'string');
  assert.ok(!('file_path' in r.mainNotebookEdit.tool_input!), 'the NotebookEdit recording carries only notebook_path');
  denied(r.mainNotebookEdit, 'NotebookEdit of a notebook under .paper/');
  denied(asOtherAgent(r.mainWriteDraft), 'Write by another agent');
  // synthetic: Claude Code 2.1.341 has no MultiEdit tool; an older one sends its path as Edit does.
  denied({ ...r.mainEditOutline, tool_name: 'MultiEdit' }, 'MultiEdit of the outline');
  // Built from the recorded Write by changing the path. Inside work/ only an answers file is not refused.
  for (const file of [
    path.join(root, '.paper', 'STATE.json'),
    path.join(root, '.paper', 'sections', '01-intro', 'VERIFICATION.json'),
    path.join(root, '.paper', 'gates', 'outline.json'),
    path.join(root, '.paper', 'APPROVALS.log'),
    path.join(root, '.paper', 'new-file.md'),
    path.join(root, '.paper'),
    path.join(root, '.paper', 'work', 'notes.txt'),
    paperWork(root, TOKEN, 'OUTPUT.json'),
    paperWork(root, TOKEN, 'BRIEF.md'),
    paperWork(root, TOKEN, 'SHOW.md'),
    paperWork(root, TOKEN, 'answers.json'),
    paperWork(root, TOKEN, 'ANSWERS.JSON'),
    paperWork(root, TOKEN, 'ANSWERS-2.json'),
    paperWork(root, TOKEN, 'ANSWERS.json.bak'),
    paperWork(root, TOKEN.toUpperCase(), 'ANSWERS.json'),
    paperWork(root, TOKEN, 'sub', 'ANSWERS.json'),
    paperWork(root, 'ANSWERS.json'),
    paperWork(root, 'short', 'ANSWERS.json'),
    path.join(root, '.paper', 'work', 'ANSWERS.json'),
    path.join(root, '.paper', 'sections', '01-intro', 'ANSWERS.json'),
  ]) {
    denied(withToolPath(r.mainWriteDraft, file), file);
  }
  // The same for Edit and NotebookEdit, built from their recordings.
  denied(withToolPath(r.mainEditOutline, paperWork(root, TOKEN, 'BRIEF.md')), 'Edit of a brief');
  denied(withToolPath(r.mainNotebookEdit, path.join(root, '.paper', 'sections', '01-intro', 'nb.ipynb')), 'NotebookEdit in a section');
});

test('a refused change under .paper/ says whose change a hand edit is: the user\'s, in their own editor', () => {
  // Some of pensmith's stops ask for a change to one of the paper's files by hand. Claude's own edit of that file
  // is refused here, and a reason that only sent it back to the skill would send it round in a circle: the skill's
  // command prints the same stop again. So the refusal says who makes such a change, and what Claude does instead.
  const root = project();
  const r = recorded(root);
  // As recorded: Write, Edit and NotebookEdit by the main session, and the Write as another agent would send it.
  const reasons = [r.mainWriteDraft, r.mainEditOutline, r.mainNotebookEdit, asOtherAgent(r.mainWriteDraft)].map((payload) => {
    const d = ask(payload);
    assert.equal(d.decision, 'deny');
    return d.reason;
  });
  for (const reason of reasons) {
    assert.match(reason, /pensmith's files change only through its own commands/);
    assert.match(reason, /asked for a change by hand/);
    assert.match(reason, /the user's to make, in their own editor/);
    assert.match(reason, /pass pensmith's message on to the user/);
    assert.match(reason, /do not make the change another way/);
  }
  // One fixed text, whatever the file and the tool: it repeats nothing from the call.
  assert.equal(new Set(reasons).size, 1);
  assert.ok(!reasons[0]!.includes(root));
  // The worker agent has no user to pass anything on to, and is told only what it may write (built from its recorded Write).
  const worker = ask(withToolPath(r.workerWrite, path.join(root, '.paper', 'sections', '01-intro', 'DRAFT.md')));
  assert.equal(worker.decision, 'deny');
  assert.doesNotMatch(worker.reason, /editor|by hand/);
});

test('outside .paper/ the main session and other agents get no decision: the user\'s own permissions apply', () => {
  const root = project();
  const r = recorded(root);
  // As recorded: a file in the project root.
  assert.deepEqual(ask(r.mainWriteOutside), { decision: 'none', reason: '' });
  assert.equal(ask(asOtherAgent(r.mainWriteOutside)).decision, 'none');
  // Built from the recordings by changing the path.
  assert.equal(ask(withToolPath(r.mainWriteOutside, path.join(root, 'src', 'paper.ts'))).decision, 'none');
  assert.equal(ask(withToolPath(r.mainWriteOutside, path.join(root, '.papers', 'x.md'))).decision, 'none', 'a folder whose name only starts with .paper');
  assert.equal(ask(withToolPath(r.mainWriteOutside, path.join(root, 'my.paper', 'x.md'))).decision, 'none');
  assert.equal(ask(withToolPath(r.mainEditOutline, path.join(root, 'notes.txt'))).decision, 'none');
  assert.equal(ask(withToolPath(r.mainNotebookEdit, path.join(root, 'analysis.ipynb'))).decision, 'none');
});

test('nobody writes into pensmith\'s session records, where a hook notes what the user typed and answered', () => {
  const root = project();
  const r = recorded(root);
  // Built from the recorded Writes by changing the path. The folder need not exist yet.
  const d = ask(withToolPath(r.mainWriteOutside, SESSION_RECORD));
  assert.equal(d.decision, 'deny');
  assert.match(d.reason, /session records/);
  for (const payload of [asOtherAgent(r.mainWriteOutside), r.workerWrite, r.mainEditOutline]) {
    assert.equal(ask(withToolPath(payload, SESSION_RECORD)).decision, 'deny');
  }
  // Through a link in the project, once the folder exists.
  mkdirSync(SESSIONS, { recursive: true });
  symlinkSync(SESSIONS, path.join(root, 'records'), 'dir');
  assert.equal(ask(withToolPath(r.mainWriteOutside, path.join(root, 'records', 'abc.json'))).decision, 'deny');
  // The rest of that data folder is not the guard's business.
  assert.equal(ask(withToolPath(r.mainWriteOutside, path.join(pensmithDataDir(), 'notes.txt'))).decision, 'none');
});

test('what the global session log spills is in the session records folder, so nobody writes over it either', async () => {
  const root = project();
  const r = recorded(root);
  // A record too long for one line of the log is written whole to a file of its own (bin/lib/session-log.ts).
  // The mark is letters only, so the log's redaction leaves it alone.
  const mark = Array.from(randomBytes(16), (b) => String.fromCharCode(97 + (b % 26))).join('');
  const log = openSessionLog({ scope: 'global', cwd: root, maxRecordBytes: 256 });
  log.event({ mark, text: 'x'.repeat(1024) });
  await log.close();
  const lines = readFileSync(path.join(pensmithDataDir(), 'session.log'), 'utf8').split('\n').filter((line) => line.includes(mark));
  assert.equal(lines.length, 1, 'the log has one line for the record');
  const { spilled_to: spilledTo } = JSON.parse(lines[0]!) as { spilled_to?: unknown };
  assert.equal(typeof spilledTo, 'string', 'the line says where the whole record went');
  const spilled = path.join(pensmithDataDir(), ...String(spilledTo).split('/'));
  assert.ok(readFileSync(spilled, 'utf8').includes(mark), 'the whole record is in that file');
  assert.equal(path.dirname(path.dirname(spilled)), SESSIONS, 'in a folder of its run, in the session records folder');
  // Built from the recorded Write and Edit by changing the path.
  const d = ask(withToolPath(r.mainWriteOutside, spilled));
  assert.equal(d.decision, 'deny', spilled);
  assert.match(d.reason, /session records/);
  assert.equal(ask(withToolPath(r.mainEditOutline, spilled)).decision, 'deny');
});

test('a target that is itself a link is refused under .paper/, and for a worker agent anywhere', () => {
  const root = project();
  const r = recorded(root);
  const outside = path.join(root, 'notes.txt');
  // The worker's own output path, planted as a link: to a file, and to nowhere.
  symlinkSync(outside, sectionWork(root, TOKEN, 'OUTPUT.json'));
  symlinkSync(path.join(root, 'missing.txt'), sectionWork(root, TOKEN, 'OUTPUT-2.json'));
  assert.equal(ask(withToolPath(r.workerWrite, sectionWork(root, TOKEN, 'OUTPUT.json'))).decision, 'deny');
  assert.equal(ask(withToolPath(r.workerWrite, sectionWork(root, TOKEN, 'OUTPUT-2.json'))).decision, 'deny');
  // A link to another action's output file is still a link, also when that action's folder holds its brief.
  briefIn(sectionWork(root, OTHER_TOKEN));
  symlinkSync(sectionWork(root, OTHER_TOKEN, 'OUTPUT.json'), paperWork(root, TOKEN, 'OUTPUT.json'));
  assert.equal(ask(withToolPath(r.workerWrite, paperWork(root, TOKEN, 'OUTPUT.json'))).decision, 'deny');
  // The main session's answers file, planted as a link.
  symlinkSync(outside, paperWork(root, TOKEN, 'ANSWERS.json'));
  assert.equal(ask(withToolPath(r.mainWriteAnswers, paperWork(root, TOKEN, 'ANSWERS.json'))).decision, 'deny');
  // A link to another action's answers file is still a link, and is refused like any other paper file.
  symlinkSync(sectionWork(root, OTHER_TOKEN, 'ANSWERS.json'), sectionWork(root, TOKEN, 'ANSWERS.json'));
  denied(withToolPath(r.mainWriteAnswers, sectionWork(root, TOKEN, 'ANSWERS.json')), 'the answers file as a link to another action\'s answers file');
  // A link in the project that leads into the paper, and one under .paper/ that leads out of it.
  symlinkSync(path.join(root, '.paper', 'sections', '01-intro', 'DRAFT.md'), path.join(root, 'draft-alias.md'));
  assert.equal(ask(withToolPath(r.mainWriteOutside, path.join(root, 'draft-alias.md'))).decision, 'deny');
  symlinkSync(outside, path.join(root, '.paper', 'sections', '01-intro', 'NOTES.md'));
  assert.equal(ask(withToolPath(r.mainWriteDraft, path.join(root, '.paper', 'sections', '01-intro', 'NOTES.md'))).decision, 'deny');
  // A link from one of the user's files to another has nothing to do with a paper.
  symlinkSync(outside, path.join(root, 'notes-alias.txt'));
  assert.equal(ask(withToolPath(r.mainWriteOutside, path.join(root, 'notes-alias.txt'))).decision, 'none');
  // Two links that point at each other lead nowhere: under .paper/ that is refused like any link.
  symlinkSync(path.join(root, '.paper', 'loop-b'), path.join(root, '.paper', 'loop-a'));
  symlinkSync(path.join(root, '.paper', 'loop-a'), path.join(root, '.paper', 'loop-b'));
  assert.equal(ask(withToolPath(r.mainWriteDraft, path.join(root, '.paper', 'loop-a'))).decision, 'deny');
});

test('a path is judged by where it really lands: a folder that is a link', () => {
  const root = project();
  const r = recorded(root);
  // A brief where each of the worker's writes below really lands, so that none is refused for want of one.
  briefIn(path.join(root, '.paper', 'sections', '01-intro'));
  // .paper/work/x -> ../sections
  symlinkSync(path.join('..', 'sections'), path.join(root, '.paper', 'work', 'x'), 'dir');
  assert.equal(ask(withToolPath(r.mainWriteDraft, path.join(root, '.paper', 'work', 'x', '01-intro', 'DRAFT.md'))).decision, 'deny');
  assert.equal(ask(withToolPath(r.workerWrite, path.join(root, '.paper', 'work', 'x', '01-intro', 'OUTPUT.json'))).decision, 'deny');
  assert.equal(ask(withToolPath(r.workerReadBrief, path.join(root, '.paper', 'work', 'x', '01-intro', 'DRAFT.md'))).decision, 'deny');
  // An action's folder that is a link to the section's own folder: the path has the allowed shape, the file would not.
  symlinkSync(path.join(root, '.paper', 'sections', '01-intro'), sectionWork(root, OTHER_TOKEN), 'dir');
  assert.equal(ask(withToolPath(r.workerWrite, sectionWork(root, OTHER_TOKEN, 'OUTPUT.json'))).decision, 'deny');
  assert.equal(ask(withToolPath(r.mainWriteAnswers, sectionWork(root, OTHER_TOKEN, 'ANSWERS.json'))).decision, 'deny');
  assert.equal(ask(withToolPath(r.workerReadBrief, sectionWork(root, OTHER_TOKEN, 'DRAFT.md'))).decision, 'deny');
  // A folder outside .paper/ that is a link into it: nothing in the typed path says .paper.
  symlinkSync(path.join(root, '.paper', 'sections'), path.join(root, 'drafts'), 'dir');
  assert.equal(ask(withToolPath(r.mainWriteOutside, path.join(root, 'drafts', '01-intro', 'DRAFT.md'))).decision, 'deny');
  assert.equal(ask(withToolPath(r.mainWriteOutside, path.join(root, 'drafts', '02-new', 'sub', 'DRAFT.md'))).decision, 'deny', 'folders that do not exist yet');
  // The other way round: a link that lands exactly on the worker's output file is that file.
  symlinkSync(sectionWork(root, TOKEN), path.join(root, 'out'), 'dir');
  assert.equal(ask(withToolPath(r.workerWrite, path.join(root, 'out', 'OUTPUT.json'))).decision, 'allow');
  assert.equal(ask(withToolPath(r.workerWrite, path.join(root, 'out', 'DRAFT.md'))).decision, 'deny');
});

test('a path spelled under .paper/ is refused even where a link there leads out of the paper', () => {
  // pensmith itself refuses to use a paper through such a link, so no working
  // paper file is reached this way. The promise is still about the name: no
  // file tool changes a file under .paper/.
  // A project whose .paper is a link to a folder elsewhere, laid out as a paper is.
  const root = mkdtempSync(path.join(tmpdir(), 'pensmith-guard-linked-'));
  const store = mkdtempSync(path.join(tmpdir(), 'pensmith-guard-store-'));
  mkdirSync(path.join(store, 'sections', '01-intro'), { recursive: true });
  mkdirSync(path.join(store, 'work', 'sections', '01-intro', TOKEN), { recursive: true });
  mkdirSync(path.join(store, 'work', 'paper', TOKEN), { recursive: true });
  symlinkSync(store, path.join(root, '.paper'), 'dir');
  const r = recorded(root);
  // The other folder even holds a brief where the worker's recorded write lands: it is refused for where that is.
  briefIn(folderOf(r.workerWrite));
  // As recorded: the paths say .paper, and here every one of them lands in the other folder.
  denied(r.mainWriteDraft, 'Write of a draft through a linked .paper');
  denied(r.mainEditOutline, 'Edit of the outline through a linked .paper');
  denied(r.mainNotebookEdit, 'NotebookEdit through a linked .paper');
  denied(asOtherAgent(r.mainWriteDraft), 'Write by another agent through a linked .paper');
  // Built from the recorded Write by changing the path.
  denied(withToolPath(r.mainWriteDraft, path.join(root, '.paper', 'STATE.json')), 'STATE.json through a linked .paper');
  denied(withToolPath(r.mainWriteDraft, path.join(root, '.Paper', 'STATE.json')), 'a path spelled .Paper');
  // The two files that can be approved are judged by where they really land, and that is no paper's work folder.
  denied(r.mainWriteAnswers, 'the answers file through a linked .paper');
  assert.equal(ask(r.workerWrite).decision, 'deny', 'the worker\'s output file through a linked .paper');
  assert.equal(ask(r.workerReadBrief).decision, 'deny', 'the worker\'s brief through a linked .paper');
  // The other folder by its own name is one of the user's folders.
  assert.equal(ask(withToolPath(r.mainWriteOutside, path.join(store, 'STATE.json'))).decision, 'none');

  // A paper one of whose section folders is a link to a folder outside it.
  const paper = project();
  const outside = mkdtempSync(path.join(tmpdir(), 'pensmith-guard-outside-'));
  symlinkSync(outside, path.join(paper, '.paper', 'sections', '03-y'), 'dir');
  const p = recorded(paper);
  denied(withToolPath(p.mainWriteDraft, path.join(paper, '.paper', 'sections', '03-y', 'DRAFT.md')), 'a draft in a linked section folder');
  denied(withToolPath(p.mainEditOutline, path.join(paper, '.paper', 'sections', '03-y', 'notes', 'new.md')), 'a new file below a linked section folder');
  assert.equal(ask(withToolPath(p.mainWriteOutside, path.join(outside, 'DRAFT.md'))).decision, 'none');
  // A work folder that is a link out of the paper holds neither file that can be approved, brief or no brief.
  briefIn(outside);
  symlinkSync(outside, sectionWork(paper, OTHER_TOKEN), 'dir');
  denied(withToolPath(p.mainWriteAnswers, sectionWork(paper, OTHER_TOKEN, 'ANSWERS.json')), 'the answers file in a linked work folder');
  assert.equal(ask(withToolPath(p.workerWrite, sectionWork(paper, OTHER_TOKEN, 'OUTPUT.json'))).decision, 'deny');
});

test('the outermost .paper folder decides: a work folder nested inside a paper\'s own files is not a work folder', () => {
  const root = project();
  const r = recorded(root);
  const nested = path.join(root, '.paper', 'sections', '01-intro', '.paper', 'work');
  // Each nested folder holds a brief, so the refusals are for the place.
  briefIn(path.join(nested, 'sections', '01-intro', TOKEN));
  briefIn(path.join(nested, 'paper', TOKEN));
  // Built from the recordings by changing the path.
  assert.equal(ask(withToolPath(r.workerWrite, path.join(nested, 'sections', '01-intro', TOKEN, 'OUTPUT.json'))).decision, 'deny');
  assert.equal(ask(withToolPath(r.workerWrite, path.join(nested, 'paper', TOKEN, 'OUTPUT.json'))).decision, 'deny');
  assert.equal(ask(withToolPath(r.mainWriteAnswers, path.join(nested, 'paper', TOKEN, 'ANSWERS.json'))).decision, 'deny');
  assert.equal(ask(withToolPath(r.workerReadBrief, path.join(nested, 'paper', TOKEN, 'BRIEF.md'))).decision, 'deny');
});

test('any letter case of .paper is protected', () => {
  // On Windows and macOS .Paper is the paper folder; on Linux it is another
  // folder, and treating it the same costs nothing.
  const root = mkdtempSync(path.join(tmpdir(), 'pensmith-guard-case-'));
  mkdirSync(path.join(root, '.Paper', 'sections', '01-intro'), { recursive: true });
  const r = recorded(root);
  // Built from the recordings by changing the path.
  for (const name of ['.Paper', '.PAPER']) {
    assert.equal(ask(withToolPath(r.mainWriteDraft, path.join(root, name, 'sections', '01-intro', 'DRAFT.md'))).decision, 'deny', name);
    assert.equal(ask(withToolPath(r.mainEditOutline, path.join(root, name, 'OUTLINE.md'))).decision, 'deny', name);
    assert.equal(ask(withToolPath(r.workerReadBrief, path.join(root, name, 'sections', '01-intro', 'DRAFT.md'))).decision, 'deny', name);
    assert.equal(ask(withToolPath(r.workerWrite, path.join(root, name, 'sections', '01-intro', 'DRAFT.md'))).decision, 'deny', name);
  }
  // Spellings Windows opens as the same folder: a trailing dot or space, a stream name.
  for (const name of ['.paper.', '.paper ', '.PAPER::$INDEX_ALLOCATION']) {
    assert.equal(ask(withToolPath(r.mainWriteDraft, path.join(root, name, 'sections', '01-intro', 'DRAFT.md'))).decision, 'deny', JSON.stringify(name));
  }
});

test('a work folder under .Paper is approved only where the system reads it as .paper', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pensmith-guard-case-work-'));
  const work = path.join(root, '.Paper', 'work', 'paper', TOKEN);
  briefIn(work);
  const r = recorded(root);
  const folds = process.platform === 'win32' || process.platform === 'darwin';
  assert.equal(ask(withToolPath(r.workerWrite, path.join(work, 'OUTPUT.json'))).decision, folds ? 'allow' : 'deny');
  assert.equal(ask(withToolPath(r.mainWriteAnswers, path.join(work, 'ANSWERS.json'))).decision, folds ? 'allow' : 'none');
});

test('the session\'s cwd changes nothing: the path alone decides', () => {
  const root = project();
  const r = recorded(root);
  const elsewhere = mkdtempSync(path.join(tmpdir(), 'pensmith-guard-elsewhere-'));
  // synthetic: `cwd` moves when Claude runs `cd`, so the recorded project folder is replaced by another one, and
  // the guard's own process is started there too.
  for (const cwd of [elsewhere, path.join(root, '.paper', 'work'), path.join(root, '.paper', 'sections', '01-intro')]) {
    const moved = (payload: HookPayload): ToolDecision => ask({ ...payload, cwd }, { cwd });
    assert.equal(moved(r.mainWriteDraft).decision, 'deny', cwd);
    assert.equal(moved(r.mainWriteOutside).decision, 'none', cwd);
    assert.equal(moved(r.mainWriteAnswers).decision, 'allow', cwd);
    assert.equal(moved(r.workerWrite).decision, 'allow', cwd);
    assert.equal(moved(r.workerReadOutside).decision, 'deny', cwd);
    assert.equal(moved(r.workerReadBrief).decision, 'none', cwd);
  }
});

test('a path that is not absolute as it was typed is approved for no one', () => {
  // synthetic: Claude Code hands a hook an absolute path. A relative one would be resolved from wherever the guard's
  // own process stands, so the approval could not say which file it was for.
  const root = project();
  const r = recorded(root);
  const output = path.join('.paper', 'work', 'sections', '01-intro', TOKEN, 'OUTPUT.json');
  const answers = path.join('.paper', 'work', 'paper', TOKEN, 'ANSWERS.json');
  assert.deepEqual(ask(withToolPath(r.workerWrite, output), { cwd: root }), { decision: 'none', reason: '' });
  assert.deepEqual(ask(withToolPath(r.mainWriteAnswers, answers), { cwd: root }), { decision: 'none', reason: '' });
  // The same two files by their absolute paths are approved, and a relative path is refused as it always was.
  assert.equal(ask(withToolPath(r.workerWrite, path.join(root, output)), { cwd: root }).decision, 'allow');
  assert.equal(ask(withToolPath(r.mainWriteAnswers, path.join(root, answers)), { cwd: root }).decision, 'allow');
  assert.equal(ask(withToolPath(r.mainWriteDraft, path.join('.paper', 'OUTLINE.md')), { cwd: root }).decision, 'deny');
  assert.equal(ask(withToolPath(r.workerWrite, 'notes.txt'), { cwd: root }).decision, 'deny');
});

test('in plan mode nothing is approved, and every refusal stands', () => {
  const root = project();
  const r = recorded(root);
  // synthetic: the recordings with the permission mode a dialog recording carries while Claude Code plans.
  const planning = (payload: HookPayload): HookPayload => ({ ...payload, permission_mode: 'plan' });
  assert.deepEqual(ask(planning(r.workerWrite)), { decision: 'none', reason: '' });
  assert.deepEqual(ask(planning(r.mainWriteAnswers)), { decision: 'none', reason: '' });
  assert.equal(ask(planning(r.mainWriteDraft)).decision, 'deny');
  assert.equal(ask(planning(r.workerReadOutside)).decision, 'deny');
});

test('the answers file is not approved where a pipe stands at its path', POSIX, () => {
  const root = project();
  const r = recorded(root);
  makePipe(paperWork(root, TOKEN, 'ANSWERS.json'));
  leftAlone(r.mainWriteAnswers, 'a pipe');
});

test('a section work folder\'s ANSWERS.json is not approved', () => {
  const root = project();
  const r = recorded(root);
  // Built from the recorded Write by changing the path: the engine asks the user from a paper-level folder only.
  leftAlone(withToolPath(r.mainWriteAnswers, sectionWork(root, TOKEN, 'ANSWERS.json')), 'a section folder');
});

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

test('a worker agent reads its brief and its output file, and nothing else', () => {
  const root = project();
  const r = recorded(root);
  // As recorded: its brief (no decision), and a file in the project root that the brief told it to read (denied).
  assert.deepEqual(ask(r.workerReadBrief), { decision: 'none', reason: '' });
  const outside = ask(r.workerReadOutside);
  assert.equal(outside.decision, 'deny');
  assert.match(outside.reason, /reads only its brief/);
  // Built from the recorded brief Read by changing the path.
  for (const file of [sectionWork(root, TOKEN, 'OUTPUT.json'), sectionWork(root, TOKEN, 'OUTPUT-2.json'), paperWork(root, TOKEN, 'BRIEF.md')]) {
    assert.equal(ask(withToolPath(r.workerReadBrief, file)).decision, 'none', file);
  }
  for (const file of [
    path.join(root, 'notes.txt'),
    // Another section's draft, and the log that names every action.
    path.join(root, '.paper', 'sections', '01-intro', 'DRAFT.md'),
    path.join(root, '.paper', 'ACTIONS.log'),
    path.join(root, '.paper', 'actions', 'sections', '01-intro', 'section-drafter-01-intro-1f9c2ab4.json'),
    path.join(root, '.paper', 'LIBRARY.json'),
    // A text answer: no role writes one, so it is not the agent's output file.
    sectionWork(root, TOKEN, 'OUTPUT.txt'),
    sectionWork(root, TOKEN, 'OUTPUT-2.txt'),
    // The user's answers, and what the user is shown before a question.
    paperWork(root, TOKEN, 'ANSWERS.json'),
    paperWork(root, TOKEN, 'SHOW.md'),
    // A folder: the work folder itself would list every action's token.
    path.join(root, '.paper', 'work'),
    sectionWork(root),
    sectionWork(root, TOKEN),
    SESSION_RECORD,
  ]) {
    assert.equal(ask(withToolPath(r.workerReadBrief, file)).decision, 'deny', file);
  }
  // A brief that is a link to one of the user's files is that file.
  mkdirSync(sectionWork(root, OTHER_TOKEN));
  symlinkSync(path.join(root, 'notes.txt'), sectionWork(root, OTHER_TOKEN, 'BRIEF.md'));
  assert.equal(ask(withToolPath(r.workerReadBrief, sectionWork(root, OTHER_TOKEN, 'BRIEF.md'))).decision, 'deny');
});

test('the main session and other agents read what they like: the guard says nothing', () => {
  const root = project();
  const r = recorded(root);
  // As recorded: the main session reads a paper file.
  assert.deepEqual(ask(r.mainRead), { decision: 'none', reason: '' });
  assert.equal(ask(asOtherAgent(r.mainRead)).decision, 'none');
  // Built from it by changing the path.
  for (const file of [path.join(root, 'notes.txt'), sectionWork(root, TOKEN, 'BRIEF.md'), SESSION_RECORD]) {
    assert.equal(ask(withToolPath(r.mainRead, file)).decision, 'none', file);
  }
});

// ---------------------------------------------------------------------------
// The skill's reference files
// ---------------------------------------------------------------------------

const PLUGIN = fileURLToPath(new URL('../../plugin', import.meta.url));
const REFERENCES = readdirSync(path.join(PLUGIN, 'skills', 'pensmith', 'reference'));

/** An installed copy of the plugin: the built guard and the skill's folder, in a folder of its own. */
function installedCopy(): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'pensmith-installed-')));
  mkdirSync(path.join(root, 'dist'));
  copyFileSync(builtPluginFile(PLUGIN, GUARD.built), path.join(root, 'dist', 'guard.mjs'));
  cpSync(path.join(PLUGIN, 'skills'), path.join(root, 'skills'), { recursive: true });
  return root;
}

const referenceIn = (root: string, ...rest: string[]): string => path.join(root, 'skills', 'pensmith', 'reference', ...rest);

/** The recorded Read of the main session, of `file`, put to the guard of the plugin installed at `root`. */
function askRead(root: string, file: string, change: Record<string, unknown> = {}, opts: { cwd?: string; pluginRoot?: string } = {}): ToolDecision {
  const payload = { ...withToolPath(load(project(), 'pretooluse-read-main.json'), file), ...change };
  return toolDecision(runToolHook({ file: path.join(root, 'dist', 'guard.mjs') }, JSON.stringify(payload), opts));
}

const NO_DECISION: ToolDecision = { decision: 'none', reason: '' };

test('the main session\'s Read of a reference file of the plugin is approved, in the turn that invoked the skill and in a later one', () => {
  const root = project();
  const r = recorded(root);
  // The built guard of this checkout, and the files it ships beside. The hook is told nothing of turns: each
  // call carries a prompt id of its own, and the approval rests on none of it.
  for (const name of REFERENCES) {
    for (const prompt_id of ['the-invoking-turn', 'a-later-turn']) {
      const d = ask({ ...withToolPath(r.mainRead, referenceIn(PLUGIN, name)), prompt_id });
      assert.equal(d.decision, 'allow', `${name}: ${d.reason}`);
      assert.match(d.reason, /reference files/);
    }
  }
  for (const permission_mode of ['default', 'acceptEdits', 'bypassPermissions']) {
    assert.equal(ask({ ...withToolPath(r.mainRead, referenceIn(PLUGIN, 'gates.md')), permission_mode }).decision, 'allow', permission_mode);
  }
  // Claude Code may set the plugin root for the hook. The guard goes by where it runs from either way.
  const installed = installedCopy();
  for (const pluginRoot of [installed, PLUGIN, path.join(installed, 'nowhere')]) {
    assert.equal(askRead(installed, referenceIn(installed, 'gates.md'), {}, { pluginRoot }).decision, 'allow', pluginRoot);
  }
});

test('nobody else\'s Read of a reference file is approved, nor one in plan mode', () => {
  const root = project();
  const r = recorded(root);
  const file = referenceIn(PLUGIN, 'gates.md');
  const worker = ask(withToolPath(r.workerReadBrief, file));
  assert.equal(worker.decision, 'deny');
  assert.match(worker.reason, /reads only its brief/);
  assert.deepEqual(ask(asOtherAgent(withToolPath(r.mainRead, file))), NO_DECISION);
  // synthetic: an input that names a subagent by its id alone.
  assert.deepEqual(ask({ ...withToolPath(r.mainRead, file), agent_id: 'a0000000000000003' }), NO_DECISION);
  assert.deepEqual(ask({ ...withToolPath(r.mainRead, file), permission_mode: 'plan' }), NO_DECISION);
});

test('only a regular file with one name, directly in the reference folder of the plugin the guard runs from, is approved', () => {
  const installed = installedCopy();
  const other = installedCopy();
  const outside = mkdtempSync(path.join(tmpdir(), 'pensmith-outside-'));
  writeFileSync(path.join(outside, 'notes.md'), 'mine\n');
  const left = (file: string, what: string): void => assert.deepEqual(askRead(installed, file), NO_DECISION, what);

  left(referenceIn(installed), 'the folder itself');
  left(path.join(installed, 'skills', 'pensmith', 'SKILL.md'), 'a file beside the folder');
  left(referenceIn(installed, 'missing.md'), 'a file that is not there');
  mkdirSync(path.join(installed, 'skills', 'pensmith', 'reference-x'));
  writeFileSync(path.join(installed, 'skills', 'pensmith', 'reference-x', 'gates.md'), 'x\n');
  left(path.join(installed, 'skills', 'pensmith', 'reference-x', 'gates.md'), 'a sibling folder');
  mkdirSync(referenceIn(installed, 'sub'));
  writeFileSync(referenceIn(installed, 'sub', 'deep.md'), 'x\n');
  left(referenceIn(installed, 'sub'), 'a folder in the folder');
  left(referenceIn(installed, 'sub', 'deep.md'), 'a file in a folder of the folder, which the plugin has none of');

  // Links that lead out, and a second name, which would read whatever else is called by it.
  symlinkSync(path.join(outside, 'notes.md'), referenceIn(installed, 'out.md'));
  left(referenceIn(installed, 'out.md'), 'a link in the folder that leads out');
  symlinkSync(outside, referenceIn(installed, 'folder-out'), 'dir');
  left(referenceIn(installed, 'folder-out', 'notes.md'), 'a linked folder in the folder that leads out');
  linkSync(path.join(outside, 'notes.md'), referenceIn(installed, 'second-name.md'));
  left(referenceIn(installed, 'second-name.md'), 'a file with a second name');
  symlinkSync(referenceIn(installed, 'loop.md'), referenceIn(installed, 'loop.md'));
  left(referenceIn(installed, 'loop.md'), 'a link to itself');
  left(referenceIn(installed, `${'a'.repeat(300)}.md`), 'a name too long to look at');
  left(referenceIn(installed, 'nul\0.md'), 'a name no file system takes');

  left(referenceIn(other, 'gates.md'), 'the folder of another copy of the plugin');
  assert.deepEqual(askRead(installed, referenceIn(other, 'gates.md'), {}, { pluginRoot: other }), NO_DECISION, 'nor when the environment names that copy');

  // A path that is not absolute as typed, or that steps back out of a folder.
  assert.deepEqual(askRead(installed, 'gates.md', {}, { cwd: referenceIn(installed) }), NO_DECISION, 'a relative path');
  left(`${referenceIn(installed)}${path.sep}..${path.sep}reference${path.sep}gates.md`, 'a path with a step back');
  // Past a link a step back lands beside what the link leads to: the words fold to the plugin's file, the system opens the decoy.
  const decoy = path.join(outside, path.basename(installed), 'skills', 'pensmith', 'reference');
  mkdirSync(decoy, { recursive: true });
  writeFileSync(path.join(decoy, 'gates.md'), 'not the plugin\'s\n');
  mkdirSync(path.join(outside, 'inner'));
  const link = `${installed}-link`;
  symlinkSync(path.join(outside, 'inner'), link, 'dir');
  const past = [link, '..', path.basename(installed), 'skills', 'pensmith', 'reference', 'gates.md'].join(path.sep);
  assert.equal(readFileSync(past, 'utf8'), 'not the plugin\'s\n');
  assert.equal(path.resolve(past), referenceIn(installed, 'gates.md'));
  left(past, 'a step back past a link');

  // The install path may be reached through a link: the file is still the plugin's own.
  const via = path.join(outside, 'via');
  symlinkSync(installed, via, 'dir');
  assert.equal(askRead(installed, referenceIn(via, 'gates.md')).decision, 'allow', 'through a link to the plugin');
});

test('a reference folder that is itself a link, or a plugin with none, approves nothing', () => {
  const outside = mkdtempSync(path.join(tmpdir(), 'pensmith-outside-'));
  writeFileSync(path.join(outside, 'gates.md'), 'mine\n');
  const linked = installedCopy();
  rmSync(referenceIn(linked), { recursive: true });
  symlinkSync(outside, referenceIn(linked), 'dir');
  assert.deepEqual(askRead(linked, referenceIn(linked, 'gates.md')), NO_DECISION);
  assert.deepEqual(askRead(linked, path.join(outside, 'gates.md')), NO_DECISION);
  const none = installedCopy();
  rmSync(referenceIn(none), { recursive: true });
  assert.deepEqual(askRead(none, referenceIn(none, 'gates.md')), NO_DECISION);
});

test('a pipe in the reference folder is left alone, and never opened', { skip: POSIX ? false : 'named pipes are POSIX' }, () => {
  const installed = installedCopy();
  makePipe(referenceIn(installed, 'pipe.md'));
  assert.deepEqual(askRead(installed, referenceIn(installed, 'pipe.md')), NO_DECISION);
});

test('a Read the guard cannot make out is never blocked for naming the reference folder', () => {
  const installed = installedCopy();
  // synthetic: the main session's Read with no path, with a path that is not one, and with a notebook's key too.
  for (const tool_input of [{}, { file_path: 7 }, { file_path: referenceIn(installed, 'gates.md'), notebook_path: 'x' }]) {
    assert.deepEqual(askRead(installed, 'unused', { tool_input }), NO_DECISION, JSON.stringify(tool_input));
  }
});

test('the reference folder is read by each system\'s own rules of a path', () => {
  const windows = { sep: '\\', foldsCase: true, folder: 'C:\\Plugins\\pensmith\\skills\\pensmith\\reference' };
  const linux = { sep: '/', foldsCase: false, folder: '/plugins/pensmith/skills/pensmith/reference' };
  const read = (typed: string, target = typed): ReferenceRead => ({ plan: false, typed, target, file: true });
  const decision = (call: ReferenceRead, place: typeof linux): string => decideReferenceRead(call, place).decision;

  // synthetic: no Windows recording exists.
  assert.equal(decision(read(`${windows.folder}\\gates.md`), windows), 'allow');
  assert.equal(decision(read('c:/plugins/PENSMITH/skills/pensmith/Reference/gates.md', `${windows.folder}\\gates.md`), windows), 'allow');
  assert.equal(decision(read('\\Plugins\\pensmith\\skills\\pensmith\\reference\\gates.md', `${windows.folder}\\gates.md`), windows), 'none', 'no drive');
  assert.equal(decision(read(`${windows.folder}-x\\gates.md`), windows), 'none');

  assert.equal(decision(read(`${linux.folder}/gates.md`), linux), 'allow');
  assert.equal(decision(read('/plugins/pensmith/skills/pensmith/Reference/gates.md'), linux), 'none', 'another folder where letter case counts');
  // A backslash is part of a name on POSIX: this file is beside the folder, not in it.
  assert.equal(decision(read(`/plugins/pensmith/skills/pensmith/reference\\gates.md`), linux), 'none');
  assert.equal(decision({ ...read(`${linux.folder}/gates.md`), file: false }, linux), 'none');
  assert.equal(decision({ ...read(`${linux.folder}/gates.md`), plan: true }, linux), 'none');
  assert.equal(decideReferenceRead(read(`${linux.folder}/gates.md`), { ...linux, folder: null }).decision, 'none');
  // A step back anywhere in the words, though the file it was looked up as lies in the folder.
  assert.equal(decision(read('/a/link/../../plugins/pensmith/skills/pensmith/reference/gates.md', `${linux.folder}/gates.md`), linux), 'none');
  assert.equal(decision(read('C:\\a\\..\\Plugins\\pensmith\\skills\\pensmith\\reference\\gates.md', `${windows.folder}\\gates.md`), windows), 'none');

  // The test that comes before any look at the disk.
  assert.ok(namesReferenceFolder('/a/skills/pensmith/reference/x.md', linux));
  assert.ok(namesReferenceFolder('C:\\a\\Skills\\pensmith\\reference\\x.md', windows));
  for (const not of ['/a/skills/pensmith/SKILL.md', '/a/skills/pensmith/reference', '/a/pensmith/reference/x.md', '/a/Skills/pensmith/reference/x.md']) {
    assert.ok(!namesReferenceFolder(not, linux), not);
  }
});

// ---------------------------------------------------------------------------
// What Claude Code sends
// ---------------------------------------------------------------------------

test('keys the guard does not know change nothing: a 2.1.345 recording and one from the terminal UI decide as their twins', () => {
  const root = project();
  const twins: Array<[string, string, string[], ToolDecision['decision']]> = [
    // 2.1.345 adds `model` and `context_window` to a tool event.
    ['pretooluse-write-worker-output.json', 'pretooluse-write-worker-output.cc345.json', ['model', 'context_window'], 'allow'],
    ['pretooluse-read-worker-outside.json', 'pretooluse-read-worker-outside.cc345.json', ['model', 'context_window'], 'deny'],
    // The terminal UI adds `scratchpad_dir`.
    ['pretooluse-write-worker-output.json', 'pretooluse-write-worker-output.ui.json', ['scratchpad_dir'], 'allow'],
  ];
  for (const [base, twin, extra, expected] of twins) {
    const a = load(root, base);
    const b = load(root, twin);
    assert.deepEqual(Object.keys(b).filter((k) => !(k in a)), extra, `${twin} carries the keys its twin lacks`);
    const asBase = ask(a);
    assert.equal(asBase.decision, expected, base);
    assert.deepEqual(ask(b), asBase, twin);
  }
});

test('synthetic: a Windows-shaped path is read as Windows reads it', () => {
  // What Claude Code sends on Windows was not observed. A drive letter and
  // backslashes are what a Windows path has; on Linux and macOS the same text
  // is one odd file name, and is still refused when it names a .paper folder.
  const root = project();
  const r = recorded(root);
  const win = (...parts: string[]): string => ['C:', 'Users', 'dev', 'thesis', ...parts].join('\\');
  assert.equal(ask(withToolPath(r.mainWriteDraft, win('.paper', 'sections', '01-intro', 'DRAFT.md'))).decision, 'deny');
  assert.equal(ask(withToolPath(r.mainWriteDraft, win('.PAPER', 'OUTLINE.md'))).decision, 'deny');
  assert.equal(ask(withToolPath(r.mainNotebookEdit, win('.paper', 'nb.ipynb'))).decision, 'deny');
  assert.equal(ask(withToolPath(r.mainWriteOutside, win('notes.txt'))).decision, 'none');
  assert.equal(ask(withToolPath(r.workerReadOutside, win('secret.txt'))).decision, 'deny');
  assert.equal(ask(withToolPath(r.workerWrite, win('.git', 'hooks', 'pre-commit'))).decision, 'deny');
  assert.equal(ask(withToolPath(r.workerWrite, win('.paper', 'sections', '01-intro', 'DRAFT.md'))).decision, 'deny');
  // The worker's output file and its brief are its own only where backslashes separate folders.
  const windows = process.platform === 'win32';
  // An approval also needs the brief, which only a folder that is there can hold. On Windows the output file asked
  // about is this project's own, whose path is spelled the same way. Elsewhere the text is one odd file name in the
  // folder the guard runs in, and that folder is given a brief so that the refusal is for the backslashes.
  const beside = mkdtempSync(path.join(tmpdir(), 'pensmith-guard-beside-'));
  briefIn(beside);
  const ownOutput = windows ? sectionWork(root, TOKEN, 'OUTPUT.json') : win('.paper', 'work', 'sections', '01-intro', TOKEN, 'OUTPUT.json');
  assert.equal(ask(withToolPath(r.workerWrite, ownOutput), { cwd: beside }).decision, windows ? 'allow' : 'deny');
  assert.equal(ask(withToolPath(r.mainWriteAnswers, win('.paper', 'work', 'paper', TOKEN, 'ANSWERS.json'))).decision, windows ? 'allow' : 'deny');
  assert.equal(ask(withToolPath(r.workerReadBrief, win('.paper', 'work', 'paper', TOKEN, 'BRIEF.md'))).decision, windows ? 'none' : 'deny');
});

test('the rules themselves, for the path forms of a system this test is not running on', () => {
  // The same decisions, asked of the rule function directly: a process on
  // Linux cannot be given Windows' separator, nor one on Windows POSIX's.
  // `brief` says the folder holds its brief, and `ownFile` that nothing else shares what stands at the path. Both are
  // true in every row but the ones that are about them.
  const call = (over: Partial<GuardCall> & { target: string }): GuardCall => ({ tool: 'write', caller: 'main', link: false, brief: true, ownFile: true, typed: over.target, given: over.target, entry: over.target, ...over });
  const win = { sep: '\\', sessionsDir: 'C:\\Users\\dev\\AppData\\Local\\pensmith\\sessions', foldsCase: true };
  const posix = { sep: '/', sessionsDir: '/home/dev/.local/share/pensmith/sessions', foldsCase: false };
  // macOS as it ships: POSIX separators, and a file system that reads .Paper and .paper as one folder.
  const mac = { ...posix, foldsCase: true };
  const out = `C:\\Users\\dev\\thesis\\.paper\\work\\sections\\01-intro\\${TOKEN}\\OUTPUT.json`;
  assert.equal(decide(call({ caller: 'pensmith', target: out }), win).decision, 'allow');
  assert.equal(decide(call({ caller: 'pensmith', target: out }), posix).decision, 'deny', 'on POSIX a backslash is part of a name');
  assert.equal(decide(call({ caller: 'pensmith', target: out, link: true }), win).decision, 'deny');
  // Without the brief the shape approves nothing, on either system. Nothing else depends on it.
  assert.equal(decide(call({ caller: 'pensmith', target: out, brief: false }), win).decision, 'deny');
  assert.equal(decide(call({ caller: 'pensmith', target: `/p/.paper/work/paper/${TOKEN}/OUTPUT-2.json`, brief: false }), posix).decision, 'deny');
  assert.equal(decide(call({ caller: 'pensmith', target: `/p/.paper/work/paper/${TOKEN}/OUTPUT-2.json` }), posix).decision, 'allow');
  const answers = `/p/.paper/work/paper/${TOKEN}/ANSWERS.json`;
  assert.equal(decide(call({ target: answers, brief: false }), posix).decision, 'allow');
  assert.equal(decide(call({ target: answers, ownFile: false }), posix).decision, 'none');
  assert.equal(decide(call({ target: answers, caller: 'other' }), posix).decision, 'none');
  assert.equal(decide(call({ target: answers, caller: 'pensmith' }), posix).decision, 'deny');
  assert.equal(decide(call({ target: answers, tool: 'edit' }), posix).decision, 'none');
  // An edit of anything else is judged as a write of it is.
  assert.equal(decide(call({ target: '/p/.paper/STATE.json', tool: 'edit' }), posix).decision, 'deny');
  assert.equal(decide(call({ tool: 'read', caller: 'pensmith', target: `/p/.paper/work/paper/${TOKEN}/OUTPUT.json`, brief: false }), posix).decision, 'none');
  assert.equal(decide(call({ target: '/p/notes.txt', brief: false }), posix).decision, 'none');
  assert.equal(decide(call({ target: 'C:\\Users\\dev\\thesis\\.paper\\STATE.json' }), win).decision, 'deny');
  assert.equal(decide(call({ target: 'C:\\Users\\dev\\thesis\\notes.txt' }), win).decision, 'none');
  assert.equal(decide(call({ target: `C:\\Users\\dev\\thesis\\.paper\\work\\paper\\${TOKEN}\\ANSWERS.json` }), win).decision, 'allow');
  assert.equal(decide(call({ target: `/p/.paper/work/sections/01-intro/${TOKEN}/ANSWERS.json` }), posix).decision, 'none');
  assert.equal(decide(call({ target: `/p/.paper/work/sections/01-intro/${TOKEN}/ANSWERS.json`, link: true }), posix).decision, 'deny', 'a link is not the answers file');
  // A text answer is nobody's file: refused for the agent, and for the main session like any other paper file.
  assert.equal(decide(call({ caller: 'pensmith', target: `/p/.paper/work/paper/${TOKEN}/OUTPUT.txt` }), posix).decision, 'deny');
  assert.equal(decide(call({ tool: 'read', caller: 'pensmith', target: `/p/.paper/work/paper/${TOKEN}/OUTPUT-2.txt` }), posix).decision, 'deny');
  assert.equal(decide(call({ target: `/p/.paper/work/paper/${TOKEN}/OUTPUT.txt` }), posix).decision, 'deny');
  // Windows names its folders without regard to case.
  assert.equal(decide(call({ target: 'c:\\users\\DEV\\appdata\\local\\Pensmith\\Sessions\\abc.json' }), win).decision, 'deny');
  assert.equal(decide(call({ target: 'C:\\Users\\dev\\AppData\\Local\\pensmith\\sessions-old\\abc.json' }), win).decision, 'none');
  assert.equal(decide(call({ target: '/home/dev/.local/share/pensmith/sessions/abc.json' }), posix).decision, 'deny');
  assert.equal(decide(call({ target: '/home/dev/.local/share/pensmith/sessions' }), posix).decision, 'deny');
  assert.equal(decide(call({ tool: 'read', caller: 'pensmith', target: `/p/.paper/work/paper/${TOKEN}/BRIEF.md` }), posix).decision, 'none');
  assert.equal(decide(call({ tool: 'read', caller: 'pensmith', target: `/p/.paper/work/paper/${TOKEN}/ANSWERS.json` }), posix).decision, 'deny');
  assert.equal(decide(call({ tool: 'read', target: '/etc/passwd' }), posix).decision, 'none');
  // With no data folder to name (Windows with LOCALAPPDATA unset) there are no session records to protect.
  assert.equal(decide(call({ target: '/home/dev/.local/share/pensmith/sessions/abc.json' }), { sep: '/', sessionsDir: null, foldsCase: false }).decision, 'none');
  // A folder name Windows would open as .paper is protected, and is nobody's work folder as spelled.
  for (const name of ['.paper.', '.paper ', '.paper::$INDEX_ALLOCATION']) {
    assert.equal(decide(call({ target: `/p/${name}/STATE.json` }), posix).decision, 'deny', JSON.stringify(name));
    assert.equal(decide(call({ caller: 'pensmith', target: `/p/${name}/work/paper/${TOKEN}/OUTPUT.json` }), posix).decision, 'deny', JSON.stringify(name));
    assert.equal(decide(call({ target: `/p/${name}/work/paper/${TOKEN}/ANSWERS.json` }), posix).decision, 'deny', JSON.stringify(name));
  }
  // A folder spelled .Paper is the paper's folder only where the file system ignores case. Elsewhere it is another
  // folder, which pensmith made nothing in: it is still protected, and nothing in it is approved.
  for (const name of ['.Paper', '.PAPER']) {
    assert.equal(decide(call({ caller: 'pensmith', target: `/p/${name}/work/paper/${TOKEN}/OUTPUT.json` }), mac).decision, 'allow', name);
    assert.equal(decide(call({ target: `/p/${name}/work/paper/${TOKEN}/ANSWERS.json` }), mac).decision, 'allow', name);
    assert.equal(decide(call({ caller: 'pensmith', target: `/p/${name}/work/paper/${TOKEN}/OUTPUT.json` }), posix).decision, 'deny', name);
    assert.equal(decide(call({ target: `/p/${name}/work/paper/${TOKEN}/ANSWERS.json` }), posix).decision, 'none', name);
    assert.equal(decide(call({ target: `/p/${name}/STATE.json` }), posix).decision, 'deny', name);
  }
  // An approval needs the path as it was typed to be absolute, as that system writes one: a relative path, or one
  // that leans on a current drive, lands wherever the process happens to stand.
  const output = `/p/.paper/work/paper/${TOKEN}/OUTPUT.json`;
  for (const typed of [`.paper/work/paper/${TOKEN}/OUTPUT.json`, `p/.paper/work/paper/${TOKEN}/OUTPUT.json`, `~/.paper/work/paper/${TOKEN}/OUTPUT.json`]) {
    assert.equal(decide(call({ caller: 'pensmith', target: output, typed }), posix).decision, 'none', typed);
    assert.equal(decide(call({ target: answers, typed }), posix).decision, 'none', typed);
  }
  for (const typed of [`.paper\\work\\paper\\${TOKEN}\\OUTPUT.json`, `\\p\\.paper\\work\\paper\\${TOKEN}\\OUTPUT.json`, `C:.paper\\work\\paper\\${TOKEN}\\OUTPUT.json`, output]) {
    assert.equal(decide(call({ caller: 'pensmith', target: out, typed }), win).decision, 'none', typed);
  }
  for (const typed of [out, out.replaceAll('\\', '/'), `\\\\server\\share\\.paper\\work\\paper\\${TOKEN}\\OUTPUT.json`]) {
    assert.equal(decide(call({ caller: 'pensmith', target: out, typed }), win).decision, 'allow', typed);
  }
  // Plan mode is the user's word that nothing is to change yet: nothing is approved in it, and every refusal stays.
  assert.equal(decide(call({ caller: 'pensmith', target: output, plan: true }), posix).decision, 'none');
  assert.equal(decide(call({ target: answers, plan: true }), posix).decision, 'none');
  assert.equal(decide(call({ target: '/p/.paper/STATE.json', plan: true }), posix).decision, 'deny');
  assert.equal(decide(call({ caller: 'pensmith', target: '/p/notes.txt', plan: true }), posix).decision, 'deny');
  // A link whose entry is outside a paper and whose target is inside one, and the reverse.
  assert.equal(decide(call({ entry: '/p/alias.md', target: '/p/.paper/sections/01-intro/DRAFT.md', link: true }), posix).decision, 'deny');
  assert.equal(decide(call({ entry: '/p/.paper/alias.md', target: '/p/notes.txt', link: true }), posix).decision, 'deny');
  // A path spelled under .paper whose folders are links that lead out of it: a refusal goes by the name as well.
  assert.equal(decide(call({ given: '/p/.paper/STATE.json', target: '/store/STATE.json' }), posix).decision, 'deny');
  assert.equal(decide(call({ given: 'C:\\Users\\dev\\thesis\\.paper\\sections\\03-y\\DRAFT.md', target: 'D:\\elsewhere\\DRAFT.md' }), win).decision, 'deny');
  assert.equal(decide(call({ given: '/p/notes/STATE.json', target: '/store/STATE.json' }), posix).decision, 'none');
  // An approval goes by where the file really lands, and never by the name.
  assert.equal(decide(call({ given: `/p/.paper/work/paper/${TOKEN}/ANSWERS.json`, target: `/store/work/paper/${TOKEN}/ANSWERS.json` }), posix).decision, 'deny');
  assert.equal(decide(call({ caller: 'pensmith', given: `/p/.paper/work/paper/${TOKEN}/OUTPUT.json`, target: `/store/work/paper/${TOKEN}/OUTPUT.json` }), posix).decision, 'deny');
  assert.equal(decide(call({ tool: 'read', caller: 'pensmith', given: `/p/.paper/work/paper/${TOKEN}/BRIEF.md`, target: `/store/work/paper/${TOKEN}/BRIEF.md` }), posix).decision, 'deny');
  assert.equal(decide(call({ caller: 'pensmith', given: '/p/out/OUTPUT.json', target: `/p/.paper/work/paper/${TOKEN}/OUTPUT.json` }), posix).decision, 'allow');
});

test('where a path really lands, asked of the resolver directly', () => {
  // The cases above put such paths through the shipped bundle and read its
  // decision. Here the resolver's own three answers are read: where the name
  // stands (`entry`), where a write would land (`target`), and whether the
  // name is a link.
  // The path as it was written (`given`) is kept beside them, no link resolved.
  const root = realpathSync.native(project());
  const draft = path.join(root, '.paper', 'sections', '01-intro', 'DRAFT.md');
  assert.deepEqual(resolveToolPath(draft), { typed: draft, given: draft, entry: draft, target: draft, link: false });
  // A file that does not exist yet, in folders that do not exist yet: the names are kept as given.
  const fresh = path.join(root, 'a', 'b', 'new.md');
  assert.deepEqual(resolveToolPath(fresh), { typed: fresh, given: fresh, entry: fresh, target: fresh, link: false });
  // A link as the last component.
  const alias = path.join(root, 'alias.md');
  symlinkSync(draft, alias);
  assert.deepEqual(resolveToolPath(alias), { typed: alias, given: alias, entry: alias, target: draft, link: true });
  // A link to a file that does not exist is followed to where it points, a relative one from its own folder.
  const dangling = path.join(root, 'dangling.md');
  symlinkSync(path.join('.paper', 'sections', '02-new', 'DRAFT.md'), dangling);
  assert.deepEqual(resolveToolPath(dangling), { typed: dangling, given: dangling, entry: dangling, target: path.join(root, '.paper', 'sections', '02-new', 'DRAFT.md'), link: true });
  // A folder that is a link: both answers are past it, for a file that exists and for one that does not.
  symlinkSync(path.join(root, '.paper', 'sections'), path.join(root, 'drafts'), 'dir');
  const through = path.join(root, 'drafts', '01-intro', 'DRAFT.md');
  assert.deepEqual(resolveToolPath(through), { typed: through, given: through, entry: draft, target: draft, link: false });
  const deeper = path.join(root, '.paper', 'sections', '09-later', 'notes', 'x.md');
  const throughDeeper = path.join(root, 'drafts', '09-later', 'notes', 'x.md');
  assert.deepEqual(resolveToolPath(throughDeeper), { typed: throughDeeper, given: throughDeeper, entry: deeper, target: deeper, link: false });
  // The other way round, a folder under .paper that is a link out of it: only the path as given still says .paper.
  const outside = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'pensmith-guard-outside-')));
  symlinkSync(outside, path.join(root, '.paper', 'sections', '03-y'), 'dir');
  const out = path.join(root, '.paper', 'sections', '03-y', 'DRAFT.md');
  assert.deepEqual(resolveToolPath(out), { typed: out, given: out, entry: path.join(outside, 'DRAFT.md'), target: path.join(outside, 'DRAFT.md'), link: false });
  // Two links that point at each other: the resolver stops, and says it is a link.
  symlinkSync(path.join(root, 'loop-b'), path.join(root, 'loop-a'));
  symlinkSync(path.join(root, 'loop-a'), path.join(root, 'loop-b'));
  const loop = resolveToolPath(path.join(root, 'loop-a'));
  assert.equal(loop.link, true);
  assert.equal(loop.given, path.join(root, 'loop-a'));
  assert.equal(loop.entry, path.join(root, 'loop-a'));
  assert.equal(path.dirname(loop.target), root);
});

test('input the guard cannot read blocks the call when it may concern a paper or a worker agent, and only then', () => {
  const root = project();
  const r = recorded(root);
  const blocked = (raw: string, what: string): void => assertBlocked(run(raw), root, what);
  const passed = (raw: string, what: string): void => {
    const res = run(raw);
    assert.deepEqual({ status: res.status, stdout: res.stdout, stderr: res.stderr }, { status: 0, stdout: '', stderr: '' }, what);
  };
  // synthetic: a recording cut off in the middle, as a broken pipe would leave it.
  const draft = JSON.stringify(r.mainWriteDraft);
  blocked(draft.slice(0, draft.length - 20), 'a cut-off Write under .paper/');
  blocked(draft.replace('.paper', '.PAPER').slice(0, -20), 'the same, spelled .PAPER');
  const outside = JSON.stringify(r.mainWriteOutside);
  assert.ok(!/\.paper/i.test(outside), 'the recorded Write outside a paper names no .paper folder');
  passed(outside.slice(0, outside.length - 20), 'a cut-off Write that names no .paper folder');
  passed('', 'no input at all');
  passed('not json', 'text that is not JSON');
  passed('[]', 'JSON that is not an object');
  blocked('{"tool_input": ".paper', 'text that is not JSON and names .paper');
  const workerRead = JSON.stringify(r.workerReadOutside);
  assert.ok(!/\.paper/i.test(workerRead));
  blocked(workerRead.slice(0, workerRead.length - 20), 'a cut-off call of a worker agent');
  // synthetic: well-formed, but the tool's path is missing or is not a string.
  const without = (payload: HookPayload, tool_input: Record<string, unknown>): string => JSON.stringify({ ...payload, tool_input });
  blocked(without(r.mainWriteDraft, { content: 'see .paper/OUTLINE.md' }), 'a Write with no path whose text names .paper');
  blocked(without(r.mainWriteDraft, { file_path: 7, content: '.paper' }), 'a Write whose path is a number');
  blocked(without(r.workerWrite, { content: 'x' }), 'a worker agent\'s Write with no path');
  blocked(without(r.workerReadBrief, {}), 'a worker agent\'s Read with no path');
  blocked(JSON.stringify({ ...r.workerReadBrief, tool_input: undefined }), 'a worker agent\'s Read with no input');
  passed(without(r.mainWriteOutside, { content: 'x' }), 'a Write with no path that names no .paper folder');
  passed(without(r.mainRead, {}), 'a Read of the main session with no path');
  // synthetic: a NotebookEdit that carries both keys is judged by both.
  const both = { ...r.mainNotebookEdit, tool_input: { ...r.mainNotebookEdit.tool_input, file_path: path.join(root, 'notes.txt') } };
  assert.equal(ask(both).decision, 'deny');
  const neither = { ...r.mainNotebookEdit, tool_input: { notebook_path: path.join(root, 'a.ipynb'), file_path: path.join(root, 'notes.txt') } };
  assert.equal(ask(neither).decision, 'none');
});

test('a path key the guard cannot read never hides one it can: a refusal still stands, and nothing is approved', () => {
  const root = project();
  const r = recorded(root);
  // synthetic throughout: a recorded call with a second path key that is not a path.
  const beside = (payload: HookPayload, key: string, value: unknown): HookPayload => ({ ...payload, tool_input: { ...payload.tool_input, [key]: value } });
  const notPaths: unknown[] = ['', 0, null, [], {}, false];
  // A session record: nothing in the input says .paper, so only the path that can be read tells.
  const record = withToolPath(r.mainWriteOutside, SESSION_RECORD);
  assert.ok(!/\.paper/i.test(JSON.stringify(record)));
  // A draft reached through a folder that is a link: the same.
  symlinkSync(path.join(root, '.paper', 'sections'), path.join(root, 'drafts'), 'dir');
  const linked = withToolPath(r.mainWriteOutside, path.join(root, 'drafts', '01-intro', 'DRAFT.md'));
  assert.ok(!/\.paper/i.test(JSON.stringify(linked)));
  // A worker agent's write of anything but its output file.
  const stray = withToolPath(r.workerWrite, path.join(root, 'notes.txt'));
  // What each gets with its one path alone, asked once.
  const alone = { record: ask(record), linked: ask(linked), draft: ask(r.mainWriteDraft), notebook: ask(r.mainNotebookEdit), stray: ask(stray) };
  assert.match(alone.record.reason, /session records/);
  assert.match(alone.linked.reason, /change only through its own commands/);
  for (const value of notPaths) {
    const what = `notebook_path: ${JSON.stringify(value)}`;
    assert.deepEqual(ask(beside(record, 'notebook_path', value)), alone.record, what);
    assert.deepEqual(ask(beside(linked, 'notebook_path', value)), alone.linked, what);
    assert.deepEqual(ask(beside(r.mainWriteDraft, 'notebook_path', value)), alone.draft, what);
    // The other way round: the notebook's path can be read, and file_path cannot.
    assert.deepEqual(ask(beside(r.mainNotebookEdit, 'file_path', value)), alone.notebook, what);
    // The worker agent's stray write is refused as before.
    assert.deepEqual(ask(beside(stray, 'notebook_path', value)), alone.stray, what);
  }
  // Neither file that can be approved gets its usual answer beside a key that could not be read: the call is blocked.
  for (const payload of [r.workerWrite, r.mainWriteAnswers, r.workerReadBrief]) {
    assertBlocked(run(beside(payload, 'notebook_path', 0)), root, 'beside a path key that could not be read');
  }
  // The answers file reached by a path that does not say .paper is approved, as it really lands there. Beside such a
  // key nothing is approved, and a path that does not say .paper leaves the call to the user's own permissions.
  symlinkSync(paperWork(root, TOKEN), path.join(root, 'answers'), 'dir');
  const alias = withToolPath(r.mainWriteOutside, path.join(root, 'answers', 'ANSWERS.json'));
  assert.equal(ask(alias).decision, 'allow');
  leftAlone(beside(alias, 'notebook_path', 0), 'the answers file through a link, beside a key that could not be read');
  // Another file of that folder reached the same way is still refused.
  denied(withToolPath(r.mainWriteOutside, path.join(root, 'answers', 'SHOW.md')), 'a work-folder file through a link that does not say .paper');
  // And one of the user's own files stays the user's business.
  assert.equal(ask(beside(r.mainWriteOutside, 'notebook_path', 0)).decision, 'none');
  assert.equal(ask(beside(r.mainWriteOutside, 'notebook_path', '')).decision, 'none');
});

// The guide page on Claude Code holds what the repository README says in short.
const READMES = ['docs/guide/claude-code.md', 'plugin/README.md'];

/** A README's text, and the sentence in it that says which writes the guard approves. */
function onApprovals(name: string): { text: string; said: string } {
  const text = readFileSync(fileURLToPath(new URL(`../../${name}`, import.meta.url)), 'utf8');
  const said = text.split(/(?<=\.)\s+/).filter((s) => /without a permission prompt/.test(s)).join(' ');
  assert.notEqual(said, '', `${name} must say that the guard approves a write without a permission prompt`);
  return { text, said };
}

test('both READMEs say which writes the guard approves without a permission prompt', () => {
  // A hook that answers in place of the user's permission prompt is something
  // a user must be able to read about. What the READMEs say is held to what
  // the guard does: the worker agent's output file is named, and the intake
  // answers file only if the guard approves that one too.
  const root = project();
  const r = recorded(root);
  const answers = ask(r.mainWriteAnswers).decision;
  const approves = {
    output: ask(r.workerWrite).decision === 'allow',
    answers: answers === 'allow',
  };
  assert.ok(approves.output, 'the worker agent\'s output file is approved');
  assert.ok(approves.answers, 'the main session\'s intake answers file is approved');
  const another = ask(asOtherAgent(r.mainWriteAnswers)).decision;
  const inSection = ask(withToolPath(r.mainWriteAnswers, sectionWork(root, TOKEN, 'ANSWERS.json'))).decision;
  for (const name of READMES) {
    const { text, said } = onApprovals(name);
    assert.match(said, /\.paper\/work\//, `${name}: where the approved files are`);
    assert.match(said, /worker agent's (own )?output file/, `${name}: the worker agent's output file`);
    assert.equal(/answers file/.test(said), approves.answers, `${name}: the intake answers file is named exactly when the guard approves it`);
    // A README that says the guard refuses changes under .paper/ also names the one file there it leaves alone.
    assert.equal(
      /leaves to your own permission settings, neither refusing nor approving it: the intake answers file/.test(text),
      answers === 'none',
      `${name}: says the intake answers file is left to the user's permissions exactly when the guard gives it no decision`,
    );
    assert.equal(
      /another agent's write of that file is left to your own permission settings/.test(text),
      another === 'none',
      `${name}: says another agent's write of the answers file is left to the user's permissions exactly when it is`,
    );
    assert.equal(/\.paper\/work\/paper\//.test(said), inSection !== 'allow', `${name}: says which work folders' answers file is approved`);
    assert.match(text, /rule of your own that asks about or denies Write still wins/, `${name}: the user's own rules come first`);
  }
});

test('both READMEs say what the approval rests on: the shape of a path, who is writing, and the brief in the folder', () => {
  // The guard reads a path and the caller, and looks for the brief the engine
  // writes into a work folder. Nothing else tells it that pensmith made the
  // folder, or that a paper is there at all, and a README must not let a user
  // take the approval for narrower or wider than it is. So the guard is asked
  // about a folder that holds nothing, and again once a brief is there, and
  // the READMEs are held to its answers.
  const bare = mkdtempSync(path.join(tmpdir(), 'pensmith-guard-bare-'));
  // The recorded paths, filled for a folder with no paper and no work folder in it.
  const r = recorded(bare);
  const approves = {
    output: ask(r.workerWrite).decision === 'allow',
    answers: ask(r.mainWriteAnswers).decision === 'allow',
    answersByAnotherAgent: ask(asOtherAgent(r.mainWriteAnswers)).decision === 'allow',
  };
  // Asking made nothing: the folder is as empty as before.
  assert.deepEqual(readdirSync(bare), []);
  // The same write once its folder holds a brief, and nothing else of a paper is there.
  briefIn(folderOf(r.workerWrite));
  const approvedBesideBrief = ask(r.workerWrite).decision === 'allow';
  for (const name of READMES) {
    const { text, said } = onApprovals(name);
    assert.equal(
      /only when that folder already holds the brief/.test(said),
      approvedBesideBrief && !approves.output,
      `${name}: says the output file is approved only in a folder that holds a brief, exactly when that is what the guard does`,
    );
    assert.equal(
      /does not check that pensmith made the folder/.test(text),
      approves.output || approves.answers,
      `${name}: says that the guard does not check who made the folder, exactly when it approves a write in a folder nobody made`,
    );
    assert.equal(
      /agent that is not pensmith's/.test(said),
      approves.answersByAnotherAgent,
      `${name}: says the answers file is also approved for an agent that is not pensmith's, exactly when it is`,
    );
  }
});

test('events and tools the guard is not for get no decision', () => {
  const root = project();
  // As recorded. hooks.json starts the guard for none of these today.
  for (const file of ['pretooluse-agent-worker.json', 'pretooluse-bash-next.json', 'sessionstart-startup.json', 'userpromptexpansion-slash-no-args.json']) {
    assert.deepEqual(ask(load(root, file)), { decision: 'none', reason: '' }, file);
  }
  // synthetic: the recorded Write of a draft, as the event after the tool ran.
  assert.equal(ask({ ...load(root, 'pretooluse-write-main-draft.json'), hook_event_name: 'PostToolUse' }).decision, 'none');
});

test('the guard prints nothing it was given: no path, no token, no content', () => {
  const root = project();
  const r = recorded(root);
  const secret = 'SECRET-MARKER-7Q4Z';
  const cases: HookPayload[] = [
    r.workerWrite,
    withToolPath(r.workerWrite, path.join(root, `${secret}.txt`)),
    withToolPath(r.workerReadBrief, path.join(root, `${secret}.txt`)),
    withToolPath(r.mainWriteDraft, path.join(root, '.paper', `${secret}.md`)),
    { ...r.mainWriteDraft, tool_input: { ...r.mainWriteDraft.tool_input, content: secret } },
    { ...r.mainWriteAnswers, tool_input: { ...r.mainWriteAnswers.tool_input, content: secret } },
  ];
  for (const payload of cases) {
    const res = run(payload);
    assert.notEqual(toolDecision(res).decision, 'none');
    const printed = res.stdout + res.stderr;
    for (const given of [root, secret, TOKEN, String(payload.tool_input?.['file_path']), 'section-drafter-01-intro']) {
      assert.ok(!printed.includes(given), `the guard printed ${given}: ${printed}`);
    }
    assert.doesNotMatch(printed, /[0-9a-f]{32}/, 'no work-folder token and no nonce');
  }
  // Another agent's write of the answers file gets no decision, and so not a word.
  leftAlone(asOtherAgent({ ...r.mainWriteAnswers, tool_input: { ...r.mainWriteAnswers.tool_input, content: secret } }), 'another agent');
});

test('plugin/dist/guard.mjs is what hooks/guard.ts builds today', async () => {
  // Every case in this file runs the bundle. One built from older source
  // would pass or fail them for the wrong reason, so the guard is built again
  // here, in memory and with the bundler's own options, and the file must
  // hold exactly that.
  const script = (name: string): string => new URL(`../../scripts/${name}`, import.meta.url).href;
  type Bundle = { entry: string; out: string };
  const { BUNDLES } = (await import(script('release-tree.mjs'))) as { BUNDLES: Bundle[] };
  const { bundleOptions } = (await import(script('bundle-options.mjs'))) as { bundleOptions: (b: Bundle) => Record<string, unknown> };
  const esbuild = (await import('esbuild')) as { build: (o: Record<string, unknown>) => Promise<{ outputFiles: Array<{ text: string }> }> };
  const bundle = BUNDLES.find((b) => b.out === GUARD.built);
  assert.ok(bundle, `scripts/release-tree.mjs builds no ${GUARD.built}`);
  const shipped = builtPluginFile(fileURLToPath(new URL('../../plugin', import.meta.url)), GUARD.built);
  const fresh = await esbuild.build({ ...bundleOptions(bundle), outfile: shipped });
  assert.ok(readFileSync(shipped, 'utf8') === fresh.outputFiles[0]!.text, `plugin/${GUARD.built} is stale: run \`npm run bundle\``);
});

test('the guard\'s source and the bundle the plugin ships give the same answers', () => {
  // The test above holds the bundle to the source it is built from. The
  // wrapper, hooks/guard.ts, reads stdin and exits, so no test can import it:
  // it is started from source here, with one input for each way it ends, and
  // must answer as the bundle does. These runs are also all a coverage run
  // sees of it.
  const root = project();
  const r = recorded(root);
  const source = { source: 'guard.ts' };
  const draft = JSON.stringify(r.mainWriteDraft);
  for (const stdin of [
    // A decision, no decision, and the two kinds of call the guard is not for.
    JSON.stringify(r.workerWrite),
    JSON.stringify(r.workerReadBrief),
    JSON.stringify(r.mainRead),
    JSON.stringify(r.mainWriteAnswers),
    JSON.stringify(asOtherAgent(r.mainWriteAnswers)),
    JSON.stringify({ ...r.mainWriteOutside, hook_event_name: 'PostToolUse' }),
    // A second path key that is not a path: beside a path that is refused, and beside one that would be approved.
    JSON.stringify({ ...r.mainWriteOutside, tool_input: { file_path: SESSION_RECORD, notebook_path: '' } }),
    JSON.stringify({ ...r.workerWrite, tool_input: { ...r.workerWrite.tool_input, notebook_path: 0 } }),
    // Input it cannot read: no path, cut off, not an object.
    JSON.stringify({ ...r.workerWrite, tool_input: { content: 'x' } }),
    draft.slice(0, draft.length - 20),
    '[]',
  ]) {
    const fromSource = runToolHook(source, stdin);
    const fromBundle = run(stdin);
    // Only the guard's own line of stderr is compared: the source runs under a loader, which may print a warning of its own.
    const said = (r: HookRun): unknown => ({ status: r.status, stdout: r.stdout, message: r.stderr.split('\n').filter((l) => l.startsWith('pensmith guard: ')) });
    assert.deepEqual(said(fromSource), said(fromBundle), stdin.slice(0, 200));
  }
});
