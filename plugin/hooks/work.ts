import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Work } from '../types'

import { home, isWindows, loadConfig } from './config'

type $ = EngineInterface

const work = atom({ plugin: 'cockpit', key: 'work' } as const, null)
const inbox = atom({ plugin: 'cockpit', key: 'inbox' } as const, null)

// Which checkout this session works in, followed from the paths its tools touch: the repos folder, herdr's worktrees,
// and Claude Code's worktrees inside a repo. The checkout is git's own top folder, so a worktree reads its own branch.

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const inside = (dir: string, path: string) => path === dir || path.startsWith(`${dir}/`)

// The folder the shell is in now, '' when unknown.
async function shellDir($: $) {
  const cwd = (await Promise.resolve($.session.cwd()).catch(() => null)) ?? ''
  return (await isWindows($)) ? forward(cwd) : cwd
}

// The folder the session started in: the first the shell was seen in.
let started = ''

// The folders a checkout may sit under, matched absolute and as ~/…
async function roots($: $) {
  const dir = await home($)
  const tilde = (path: string) => (path.startsWith(`${dir}/`) ? `~${path.slice(dir.length)}` : path)
  const reposDir = (await loadConfig($)).reposDir
  // The session's own folders too, so one started outside the repos folder can come back to it after a visit to another repo.
  const own = await shellDir($)
  started ||= own
  const folders = [reposDir, `${dir}/.herdr/worktrees`, ...[started, own].filter(f => f && f !== dir && f !== reposDir)]
  const pattern = folders.flatMap(f => [f, tilde(f)]).map(escape).join('|')
  return { reposDir, folders, pattern, dir, own }
}

const resolved = new Map<string, Work | null>()

function isDir($: $, path: string) {
  return $.fs.stat(path).then(s => s.kind === 'dir', () => false)
}

// The folder git is to be asked about for a path in the checkout `outer`: the path itself in one of Claude Code's
// worktrees, else the checkout right inside `outer` that holds it, and so on inward, else `outer`. A checkout inside
// another has a `.git` folder; a submodule has a file and stays part of the outer one.
async function within($: $, outer: string, path: string): Promise<string> {
  const rest = path.slice(outer.length)
  if (rest.startsWith('/.claude/worktrees/')) return path
  const name = rest.split('/')[1]
  return name && (await isDir($, `${outer}/${name}/.git`)) ? within($, `${outer}/${name}`, path) : outer
}

// The checkout holding a path, by git, with the repo named after its origin remote, as GitHub names it.
async function checkoutOf($: $, path: string): Promise<Work | null> {
  // A checkout already known holds most paths: no git call for them.
  const known = [...resolved.values()].filter((w): w is Work => w !== null).sort((a, b) => b.dir.length - a.dir.length)
  const holder = known.find(w => inside(w.dir, path))
  let dir = holder ? await within($, holder.dir, path) : path
  if (holder && dir === holder.dir) return holder
  // A file, or one a Write is about to create: its nearest existing folder.
  while (dir.length > 1 && !(await isDir($, dir))) dir = dir.slice(0, dir.lastIndexOf('/')) || '/'
  const hit = resolved.get(dir)
  if (hit !== undefined) return hit
  const top = await $.process.run(['git', '-C', dir, 'rev-parse', '--show-toplevel'])
  let found: Work | null = null
  if (top.exitCode === 0) {
    const root = top.stdout.trim()
    const origin = await $.process.run(['git', '-C', root, 'remote', 'get-url', 'origin'])
    const common = await $.process.run(['git', '-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'])
    const named = origin.exitCode === 0 ? origin.stdout.trim() : common.exitCode === 0 ? common.stdout.trim().replace(/\/\.git\/?$/, '') : root
    found = { repo: named.replace(/\.git$/, '').split(/[/:]/).pop() || root, dir: root }
  }
  resolved.set(dir, found)
  return found
}

async function follow($: $, path: string) {
  const current = await read($, work)
  const found = await checkoutOf($, path)
  if (!found || (found.dir === current?.dir && found.repo === current.repo)) return
  const branch = await checkedOut($, found.dir)
  // A checkout another lookup set while git ran is newer than this one: it stays.
  await update($, work, now => (now?.dir === current?.dir && now?.repo === current?.repo ? { ...found, branch } : now))
}

// The branch a checkout has now, '' for none (a detached HEAD, or git failing).
async function checkedOut($: $, dir: string) {
  const { exitCode, stdout } = await $.process.run(['git', '-C', dir, 'branch', '--show-current'])
  return exitCode === 0 ? stdout.trim() : ''
}

// Windows tool text in the form the checkouts are kept in: `\` as `/`, and an MSYS `/f/…` as `F:/…`.
const forward = (text: string) => text.replaceAll('\\', '/').replace(/(^|[\s'"`=(;|&])\/([A-Za-z])\//g, (_, lead: string, drive: string) => `${lead}${drive.toUpperCase()}:/`)

// Where `cd to` leads from a folder.
const cd = (from: string, to: string) =>
  /^(\/|[A-Za-z]:\/)/.test(to) ? to : to.split('/').reduce((at, part) => (part === '..' ? at.slice(0, at.lastIndexOf('/')) : part && part !== '.' ? `${at}/${part}` : at), from.replace(/\/$/, ''))

// The checkout path a tool call names last, if any.
async function pathIn($: $, args: Record<string, unknown>) {
  const joined = ['command', 'file_path', 'path', 'notebook_path']
    .map(key => args[key])
    .filter((v): v is string => typeof v === 'string')
    .join(' ')
  const text = (await isWindows($)) ? forward(joined) : joined
  const { reposDir, folders, pattern, dir, own } = await roots($)
  const absolute = [...text.matchAll(new RegExp(`(?:${pattern})/[^\\s'"\`;|&()<>]+`, 'g'))].map(m => m[0].replace(/^~/, dir))
  // Each relative cd starts where the one before it led, the first in the shell's folder. One that cannot be read
  // (quoted, a variable) leaves that unknown until the next absolute one.
  let at: string | undefined = own || reposDir
  let relative: string | undefined
  let last: string | undefined
  for (const [, to] of text.matchAll(/(?:^|[;&|\n]\s*|\b(?:do|then)\s+)cd\b(?:\s+(?!-)([\w.~:/-]+)(?=[\s;&|/]|$))?/g)) {
    const isAbsolute = to !== undefined && /^([/~]|[A-Za-z]:)/.test(to)
    at = to !== undefined && (isAbsolute || at !== undefined) ? cd(at ?? '', to.replace(/^~(?=\/|$)/, dir)) : undefined
    if (!at || at === reposDir || !folders.some(f => inside(f, at ?? ''))) continue
    relative = isAbsolute ? undefined : at
    last = at
  }
  return relative ?? absolute.at(-1) ?? last
}

// Follows the path a tool call names, and returns it for `noteBranch`: once the call ran, its cd's start elsewhere.
export async function trackWork($: $, args: Record<string, unknown>) {
  const path = await pathIn($, args)
  if (!path) return undefined
  // Inside the current checkout nothing changes, unless the path enters a worktree or another checkout within it.
  const current = await read($, work)
  if (!(current && inside(current.dir, path) && (await within($, current.dir, path)) === current.dir)) await follow($, path)
  return path
}

// The session's own folder at start: one opened in a worktree's space knows its checkout before any tool runs.
export async function seedWork($: $, cwd: string) {
  const { reposDir, dir } = await roots($)
  if (cwd !== reposDir && cwd !== dir) await follow($, cwd)
}

// A review session works on the PR it was opened for, whatever branch its checkout has.
export async function reviewFocus($: $) {
  const url = await $.env.get('COCKPIT_REVIEW_PR')
  return url ? { url, number: Number(url.split('/').pop()), branch: (await $.env.get('COCKPIT_REVIEW_BRANCH')) || undefined } : null
}

// After a tool call that ran in the followed checkout, its branch as this session left it. Another session switching
// a shared checkout's branch does not reach this one until it works there again.
export async function noteBranch($: $, path: string | undefined) {
  const current = await read($, work)
  if (!current) return
  if (!inside(current.dir, path ?? (await shellDir($)))) return
  const branch = await checkedOut($, current.dir)
  if (branch === current.branch) return
  await update($, work, now => (now?.dir === current.dir && now.repo === current.repo ? { ...now, branch } : now))
}

export async function branchOf($: $, current: Work) {
  const focus = await reviewFocus($)
  if (focus) return focus.branch
  const branch = current.branch ?? (await checkedOut($, current.dir))
  if (['main', 'master', 'develop', ''].includes(branch)) return undefined
  // A branch whose PR already merged, still checked out, is not what a new session works on: no ticket, PR or CI from it.
  const data = (await read($, inbox)) as { merged?: { repo: string; branch: string }[] } | null
  return data?.merged?.some(m => m.branch === branch && m.repo === current.repo) ? undefined : branch
}
