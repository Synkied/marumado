import { useState } from 'react'
import type { TaskDetail, TaskWork } from '../lib/types'
import { usePoll, type PollState } from '../lib/usePoll'
import './agentChanges.css'
import './taskWork.css'

type Diff = { path: string; diff: string; truncated: boolean }

const STATUS_WORD: Record<string, string> = { A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed', '?': 'New' }
const STATUS_DATA: Record<string, string> = { A: 'added', D: 'deleted', R: 'renamed', '?': 'new' }

const CHECK_WORDS: Record<string, string> = {
  running: 'Its plan’s check is running.',
  passed: 'Its plan’s check passed.',
  failed: 'Its plan’s check failed: the steps under it wait.',
  fixing: 'Its plan’s check failed: the agent is fixing what it reported.',
  skipped: 'It finished before its plan had a check: not checked.',
}

/** The agent's work on a task, to review: its branch or folder, its commits, and its changed files with their diffs.
    What can be done with it (merge, pull request, send back, discard) is in the task's next-move bar. */
export function TaskWorkView({ task, work, busy, onCheck }: { task: TaskDetail; work: PollState<TaskWork>; busy: boolean; onCheck: () => void }) {
  const [picked, setPicked] = useState('')

  const w = work.data
  const files = w?.files ?? []
  const selected = files.some((f) => f.path === picked) ? picked : (files[0]?.path ?? '')
  const file = files.find((f) => f.path === selected)
  const diff = usePoll<Diff>(selected ? `tasks/${task.id}/work?path=${encodeURIComponent(selected)}` : null, 30_000)
  const content = diff.data?.path === selected ? diff.data : undefined
  const branch = w?.kind === 'branch'

  return (
    <div className="taskwork">
      {task.check_state && CHECK_WORDS[task.check_state] && (
        <p className={`taskwork__check${task.check_state === 'failed' ? ' signal-text' : ''}`}>
          <span className={`row__lamp${task.check_state === 'failed' ? ' row__lamp--fault' : task.check_state === 'passed' ? ' row__lamp--done' : task.check_state === 'running' || task.check_state === 'fixing' ? ' row__lamp--on' : ''}`} aria-hidden="true" />
          <span>
            {CHECK_WORDS[task.check_state]}
            {task.check_tries > 0 && ` Sent back ${task.check_tries} time${task.check_tries === 1 ? '' : 's'}.`} Its output is under Activity.
          </span>
          {task.check_state === 'failed' && (
            <button className="btn btn--quiet" type="button" disabled={busy} onClick={onCheck}>
              Run the check again
            </button>
          )}
        </p>
      )}

      {work.error && !w ? (
        <p className="notice signal-text" role="alert">Couldn’t read it: {work.error.message}</p>
      ) : !w ? (
        <p className="sheet__lede" role="status">Reading the repository…</p>
      ) : w.reason ? (
        <p className="sheet__lede">{w.reason}</p>
      ) : (
        <div className="taskwork__where">
          <p className="sheet__lede taskwork__summary">
            {branch ? (
              <>
                On its own branch <code>{w.branch}</code>
                {task.landed === 'merged' ? <>, merged into <code>{w.into || 'the project'}</code>.</> : (
                  <>
                    : {w.ahead} commit{w.ahead === 1 ? '' : 's'} to go into <code>{w.into || 'the project’s branch'}</code>
                    {w.behind > 0 && <>, which has moved on by {w.behind} since</>}.
                  </>
                )}
              </>
            ) : (
              <>In the project’s folder{w.into && <> on <code>{w.into}</code></>}: what changed there since it got the task, committed or not.</>
            )}
          </p>
          {w.commits.length > 0 && (
            <ul className="tlog__files taskwork__commits" aria-label="Commits">
              {w.commits.map((c) => (
                <li key={c.sha}>
                  <span className="tlog__sha">{c.sha}</span> <span className="taskwork__subject">{c.subject}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {w && !w.reason && (files.length ? (
        <section className="taskwork__files" aria-label="Files changed">
          <div className="changes__layout taskwork__layout">
            <nav className="changes__nav" aria-label="Changed files">
              <ul className="changes__tree">
                {files.map((f) => (
                  <li key={f.path}>
                    <button type="button" className="changes__file" data-status={STATUS_DATA[f.status] ?? 'modified'} aria-pressed={selected === f.path} onClick={() => setPicked(f.path)} title={f.path}>
                      <span className="changes__filename">{f.path}</span>
                      <span className="taskwork__counts" aria-label={`${f.add} lines added, ${f.del} removed`}>
                        {f.add > 0 && <span className="changes__added">+{f.add}</span>}
                        {f.del > 0 && <span className="changes__removed">−{f.del}</span>}
                      </span>
                    </button>
                  </li>
                ))}
                {(w.file_count ?? 0) > files.length && <li className="taskwork__more">and {(w.file_count ?? 0) - files.length} more</li>}
              </ul>
            </nav>
            <section className="changes__detail" aria-label="File changes">
              <header className="changes__detail-head">
                <strong>{selected}</strong>
                <span>{file && (STATUS_WORD[file.status] ?? file.status)}</span>
                {file?.original && <span>from {file.original}</span>}
              </header>
              {diff.error ? (
                <p className="notice signal-text">Couldn’t read this diff: {diff.error.message}</p>
              ) : !content ? (
                <p className="notice" role="status">Loading diff…</p>
              ) : content.diff ? (
                <>
                  {content.truncated && <p className="notice">Showing the first 256 KB of this diff.</p>}
                  <pre className="changes__diff" tabIndex={0} aria-label={`Diff for ${selected}`}>
                    <code>
                      {content.diff.split('\n').map((line, i) => (
                        <span key={i} className={line.startsWith('+') && !line.startsWith('+++') ? 'changes__added' : line.startsWith('-') && !line.startsWith('---') ? 'changes__removed' : line.startsWith('@@') ? 'changes__hunk' : undefined}>
                          {line}
                          {'\n'}
                        </span>
                      ))}
                    </code>
                  </pre>
                </>
              ) : (
                <p className="notice">No text diff: a binary file, an empty one, or only its mode changed.</p>
              )}
            </section>
          </div>
        </section>
      ) : (
        <p className="sheet__lede">{branch ? 'Nothing on its branch that isn’t in the project already.' : 'Nothing changed in the project’s folder.'}</p>
      ))}

    </div>
  )
}
