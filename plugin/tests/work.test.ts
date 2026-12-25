import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'

const plain = (path: string) => path.replace(/^[A-Za-z]:/, '').replaceAll('\\', '/')

const HOME = '/home/me'
const REPO = `${HOME}/code/api`
const CLAUDE_TREE = `${REPO}/.claude/worktrees/fix`
const HERDR_TREE = `${HOME}/.herdr/worktrees/api/me-eng-4`
const FOLDERS = [`${HOME}/code`, REPO, `${REPO}/src`, CLAUDE_TREE, `${CLAUDE_TREE}/src`, HERDR_TREE, `${HERDR_TREE}/src`]

// git's answers for the three checkouts: the main one, a Claude Code worktree inside it, a herdr worktree outside.
const ran = (exitCode: number, stdout = '', stderr = '') => ({ exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false })

const git = (args: readonly string[]) => {
  const dir = args[args.indexOf('-C') + 1] ?? ''
  const top = [CLAUDE_TREE, HERDR_TREE, REPO].find(t => dir === t || dir.startsWith(`${t}/`))
  if (!top) return ran(128, '', 'not a git repository')
  if (args.includes('--show-toplevel')) return ran(0, `${top}\n`)
  if (args.includes('get-url')) return ran(0, 'git@github.com:o/api.git\n')
  if (args.includes('--show-current')) return ran(0, `${top === REPO ? 'main' : 'me/eng-4'}\n`)
  return ran(0)
}

test('a session follows the checkout its tools touch, worktrees included', async ($, on) => {
  on('env.get', (_, e) => ({ value: (e as { name?: string }).name === 'HOME' ? HOME : undefined }))
  on('fs.read', (_, e) => {
    const path = plain((e as { path?: string }).path ?? '')
    if (path.endsWith('/.config/cockpit/config.json')) return { value: JSON.stringify({ reposDir: '~/code', tickets: { enabled: false } }) }
    throw new Error('ENOENT')
  })
  on('fs.write', () => ({ value: undefined }))
  on('fs.list', () => ({ value: [] }))
  on('fs.stat', (_, e) => {
    const path = plain((e as { path?: string }).path ?? '')
    if (FOLDERS.includes(path)) return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false } }
    throw new Error('ENOENT')
  })
  on('process.run', (_, e) => ({ value: e.argv[0] === 'git' ? git(e.argv) : ran(0) }))
  on('tool.call', () => ({ result: {} }))
  // The kit keeps $.state beneath this hook: each write of the session's checkout is seen on its way down.
  let seen: unknown = null
  on('state.set', ($, e, next) => {
    const set = e as unknown as { key?: string; value?: unknown }
    if (set.key === 'work') seen = set.value
    return next(e)
  })
  const work = async () => seen

  await $.tool.call({ tool: 'Read', file_path: `${REPO}/src/a.ts` })
  expect(await work()).toEqual({ repo: 'api', dir: REPO, branch: 'main' })

  await $.tool.call({ tool: 'Edit', file_path: `${CLAUDE_TREE}/src/a.ts`, old_string: 'a', new_string: 'b' })
  expect(await work()).toEqual({ repo: 'api', dir: CLAUDE_TREE, branch: 'me/eng-4' })

  await $.tool.call({ tool: 'Bash', command: `cd ~/.herdr/worktrees/api/me-eng-4/src && ls` })
  expect(await work()).toEqual({ repo: 'api', dir: HERDR_TREE, branch: 'me/eng-4' })
})

test('a session started outside the repos folder follows its own folder again after a visit to another repo', async ($, on) => {
  const OWN = `${HOME}/dotfiles`
  const own = (args: readonly string[]) => {
    const dir = plain(args[args.indexOf('-C') + 1] ?? '')
    if (!(dir === OWN || dir.startsWith(`${OWN}/`))) return git(args)
    if (args.includes('--show-toplevel')) return ran(0, `${OWN}\n`)
    if (args.includes('get-url')) return ran(0, 'git@github.com:o/dotfiles.git\n')
    return ran(0, 'main\n')
  }
  on('env.get', (_, e) => ({ value: (e as { name?: string }).name === 'HOME' ? HOME : undefined }))
  on('session.cwd', () => ({ value: OWN }))
  on('fs.read', (_, e) => {
    const path = plain((e as { path?: string }).path ?? '')
    if (path.endsWith('/.config/cockpit/config.json')) return { value: JSON.stringify({ reposDir: '~/code', tickets: { enabled: false } }) }
    throw new Error('ENOENT')
  })
  on('fs.write', () => ({ value: undefined }))
  on('fs.list', () => ({ value: [] }))
  on('fs.stat', (_, e) => {
    const path = plain((e as { path?: string }).path ?? '')
    if ([...FOLDERS, OWN, `${OWN}/herdr`].includes(path)) return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false } }
    throw new Error('ENOENT')
  })
  on('process.run', (_, e) => ({ value: e.argv[0] === 'git' ? own(e.argv) : ran(0) }))
  on('tool.call', () => ({ result: {} }))
  let seen: unknown = null
  on('state.set', ($, e, next) => {
    const set = e as unknown as { key?: string; value?: unknown }
    if (set.key === 'work') seen = set.value
    return next(e)
  })

  await $.tool.call({ tool: 'Read', file_path: `${REPO}/src/a.ts` })
  expect(seen).toEqual({ repo: 'api', dir: REPO, branch: 'main' })

  await $.tool.call({ tool: 'Bash', command: `cd ~/dotfiles/herdr && ls` })
  expect(seen).toEqual({ repo: 'dotfiles', dir: OWN, branch: 'main' })
})

test('a session follows a checkout named with backslashes or an MSYS drive path', async ($, on) => {
  // Off Windows the test kit resolves `F:/code/api` under its working dir: match from the drive on.
  const drive = (path: string) => plain(path.replace(/^.*[\\/](?=[A-Za-z]:[\\/])/, ''))
  const WIN = 'F:/code/api'
  const WIN2 = 'F:/code/web'
  on('env.get', (_, e) => ({ value: ({ HOME: 'C:/Users/me', OS: 'Windows_NT' } as Record<string, string>)[(e as { name?: string }).name ?? ''] }))
  on('fs.read', (_, e) => {
    if (plain((e as { path?: string }).path ?? '').endsWith('/.config/cockpit/config.json')) return { value: JSON.stringify({ reposDir: 'F:/code', tickets: { enabled: false } }) }
    throw new Error('ENOENT')
  })
  on('fs.write', () => ({ value: undefined }))
  on('fs.list', () => ({ value: [] }))
  on('fs.stat', (_, e) => {
    if ([WIN, `${WIN}/src`, WIN2].map(plain).includes(drive((e as { path?: string }).path ?? ''))) return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false } }
    throw new Error('ENOENT')
  })
  on('process.run', (_, e) => {
    if (e.argv[0] !== 'git') return { value: ran(0) }
    const dir = plain(e.argv[e.argv.indexOf('-C') + 1] ?? '')
    const top = [WIN, WIN2].find(t => dir === plain(t) || dir.startsWith(`${plain(t)}/`))
    if (!top) return { value: ran(128, '', 'not a git repository') }
    if (e.argv.includes('--show-toplevel')) return { value: ran(0, `${top}\n`) }
    if (e.argv.includes('get-url')) return { value: ran(0, `git@github.com:o/${top.split('/').pop()}.git\n`) }
    return { value: ran(0) }
  })
  on('tool.call', () => ({ result: {} }))
  let seen: unknown = null
  on('state.set', ($, e, next) => {
    const set = e as unknown as { key?: string; value?: unknown }
    if (set.key === 'work') seen = set.value
    return next(e)
  })

  await $.tool.call({ tool: 'Read', file_path: String.raw`F:\code\api\src\a.ts` })
  expect(seen).toEqual({ repo: 'api', dir: WIN, branch: '' })

  await $.tool.call({ tool: 'Bash', command: 'cd /f/code/web && ls' })
  expect(seen).toEqual({ repo: 'web', dir: WIN2, branch: '' })
})

test("a checkout's branch is the one this session last saw there, not one another session switched it to", async ($, on) => {
  // The branch git answers now: another session sharing the checkout switches it.
  let checkedOut = 'me/eng-1'
  let own = `${HOME}/code`
  on('env.get', (_, e) => ({ value: (e as { name?: string }).name === 'HOME' ? HOME : undefined }))
  on('session.cwd', () => ({ value: own }))
  on('fs.read', (_, e) => {
    const path = plain((e as { path?: string }).path ?? '')
    if (path.endsWith('/.config/cockpit/config.json')) return { value: JSON.stringify({ reposDir: '~/code', tickets: { enabled: false } }) }
    throw new Error('ENOENT')
  })
  on('fs.write', () => ({ value: undefined }))
  on('fs.list', () => ({ value: [] }))
  on('fs.stat', (_, e) => {
    const path = plain((e as { path?: string }).path ?? '')
    if (FOLDERS.includes(path)) return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false } }
    throw new Error('ENOENT')
  })
  on('process.run', (_, e) => ({ value: e.argv[0] !== 'git' ? ran(0) : e.argv.includes('--show-current') ? ran(0, `${checkedOut}\n`) : git(e.argv) }))
  on('tool.call', () => ({ result: {} }))
  let seen: unknown = null
  on('state.set', ($, e, next) => {
    const set = e as unknown as { key?: string; value?: unknown }
    if (set.key === 'work') seen = set.value
    return next(e)
  })

  await $.tool.call({ tool: 'Bash', command: 'git -C ~/code/api status --short' })
  expect(seen).toEqual({ repo: 'api', dir: REPO, branch: 'me/eng-1' })

  checkedOut = 'me/eng-2'
  await $.tool.call({ tool: 'Bash', command: 'ls /tmp' })
  expect(seen).toEqual({ repo: 'api', dir: REPO, branch: 'me/eng-1' })

  await $.tool.call({ tool: 'Bash', command: 'git -C ~/code/api log -1' })
  expect(seen).toEqual({ repo: 'api', dir: REPO, branch: 'me/eng-2' })

  // In a session started in the checkout, a command naming no path runs there.
  own = REPO
  checkedOut = 'me/eng-3'
  await $.tool.call({ tool: 'Bash', command: 'git switch -c me/eng-3' })
  expect(seen).toEqual({ repo: 'api', dir: REPO, branch: 'me/eng-3' })
})

// A session on a repos folder where these are main checkouts (`.git` is a folder) and these are submodules (`.git` is
// a file), with the git calls it makes and the checkout it shows.
const nested = (on: On, checkouts: string[], submodules: string[] = [], windows = false) => {
  // Off Windows the test kit resolves `F:/code` under its working dir: match from the drive on.
  const at = (path: string) => plain(path.replace(/^.*[\\/](?=[A-Za-z]:[\\/])/, ''))
  const tops = [...checkouts, ...submodules].sort((a, b) => b.length - a.length)
  const seen: { work: unknown; git: string[]; cwd: string; branch: string; run: () => void } = { work: null, git: [], cwd: '', branch: 'main', run: () => undefined }
  const env: Record<string, string> = windows ? { HOME: 'C:/Users/me', OS: 'Windows_NT' } : { HOME }
  on('env.get', (_, e) => ({ value: env[(e as { name?: string }).name ?? ''] }))
  on('session.cwd', () => ({ value: seen.cwd }))
  on('fs.read', (_, e) => {
    const path = plain((e as { path?: string }).path ?? '')
    if (path.endsWith('/.config/cockpit/config.json')) return { value: JSON.stringify({ reposDir: windows ? 'F:/code' : '~/code', tickets: { enabled: false } }) }
    throw new Error('ENOENT')
  })
  on('fs.write', () => ({ value: undefined }))
  on('fs.list', () => ({ value: [] }))
  on('fs.stat', (_, e) => {
    const path = at((e as { path?: string }).path ?? '')
    const folders = [`${HOME}/code`, 'F:/code', ...tops, ...tops.map(t => `${t}/src`), ...checkouts.map(t => `${t}/.git`), `${HOME}/code/clients`].map(plain)
    const kind = folders.includes(path) ? 'dir' : submodules.map(t => plain(`${t}/.git`)).includes(path) ? 'file' : undefined
    if (kind) return { value: { kind, size: 0, mtimeMs: 0, isLink: false } }
    throw new Error('ENOENT')
  })
  on('process.run', (_, e) => {
    if (e.argv[0] !== 'git') return { value: ran(0) }
    const dir = plain(e.argv[e.argv.indexOf('-C') + 1] ?? '')
    if (!e.argv.includes('--show-current')) seen.git.push(dir)
    const top = tops.find(t => dir === plain(t) || dir.startsWith(`${plain(t)}/`))
    if (!top) return { value: ran(128, '', 'not a git repository') }
    if (e.argv.includes('--show-toplevel')) return { value: ran(0, `${top}\n`) }
    if (e.argv.includes('get-url')) return { value: ran(0, `git@github.com:acme/${top.split('/').pop()}.git\n`) }
    return { value: ran(0, `${seen.branch}\n`) }
  })
  on('tool.call', () => {
    seen.run()
    return { result: {} }
  })
  on('state.set', ($, e, next) => {
    const set = e as unknown as { key?: string; value?: unknown }
    if (set.key === 'work') seen.work = set.value
    return next(e)
  })
  return seen
}

const shown = (dir: string) => ({ repo: dir.split('/').pop(), dir, branch: 'main' })

test('a session follows a checkout inside another one, and back out', async ($, on) => {
  const OUTER = `${HOME}/code/platform`
  const [API, WEB, DESIGN] = [`${OUTER}/api`, `${OUTER}/web`, `${OUTER}/web/design`]
  const seen = nested(on, [OUTER, API, WEB, DESIGN])
  seen.cwd = OUTER

  await $.tool.call({ tool: 'Read', file_path: `${OUTER}/src/a.ts` })
  expect(seen.work).toEqual(shown(OUTER))
  await $.tool.call({ tool: 'Read', file_path: `${API}/src/a.ts` })
  expect(seen.work).toEqual(shown(API))
  await $.tool.call({ tool: 'Read', file_path: `${DESIGN}/src/a.ts` })
  expect(seen.work).toEqual(shown(DESIGN))
  await $.tool.call({ tool: 'Read', file_path: `${WEB}/src/a.ts` })
  expect(seen.work).toEqual(shown(WEB))
  await $.tool.call({ tool: 'Read', file_path: `${OUTER}/README.md` })
  expect(seen.work).toEqual(shown(OUTER))

  // Each checkout is asked of git once.
  const asked = seen.git.length
  for (const dir of [API, OUTER, WEB, `${OUTER}/`, DESIGN]) await $.tool.call({ tool: 'Bash', command: `ls ${dir}` })
  expect(seen.work).toEqual(shown(DESIGN))
  expect(seen.git.length).toBe(asked)
})

test('a submodule and a repo deeper in a checkout stay part of it', async ($, on) => {
  const OUTER = `${HOME}/code/suite`
  const [SUB, VENDORED, INNER] = [`${OUTER}/sub`, `${OUTER}/vendor/kit`, `${OUTER}/app`]
  const seen = nested(on, [OUTER, VENDORED, INNER, `${INNER}/vendor/kit`], [SUB])
  seen.cwd = OUTER

  await $.tool.call({ tool: 'Read', file_path: `${OUTER}/src/a.ts` })
  for (const dir of [SUB, VENDORED]) {
    await $.tool.call({ tool: 'Read', file_path: `${dir}/src/a.ts` })
    expect(seen.work).toEqual(shown(OUTER))
  }
  await $.tool.call({ tool: 'Read', file_path: `${INNER}/vendor/kit/src/a.ts` })
  expect(seen.work).toEqual(shown(INNER))
})

test("a relative cd starts from the shell's folder, else from the repos folder", async ($, on) => {
  const CLIENTS = `${HOME}/code/clients`
  const [SITE, SHOP, WEB] = [`${CLIENTS}/site`, `${CLIENTS}/shop`, `${HOME}/code/web`]
  const seen = nested(on, [SITE, SHOP, WEB])

  // A plain folder holding repos.
  seen.cwd = CLIENTS
  await $.tool.call({ tool: 'Bash', command: 'cd site && ls' })
  expect(seen.work).toEqual(shown(SITE))
  seen.cwd = SITE
  await $.tool.call({ tool: 'Bash', command: 'cd ../shop && ls' })
  expect(seen.work).toEqual(shown(SHOP))
  await $.tool.call({ tool: 'Bash', command: 'cd ~/code && cd web' })
  expect(seen.work).toEqual(shown(WEB))
  seen.cwd = `${HOME}/code`
  await $.tool.call({ tool: 'Bash', command: 'cd clients/site/src; ls' })
  expect(seen.work).toEqual(shown(SITE))
})

test('a branch switched right after a cd into an inner checkout is its branch', async ($, on) => {
  const OUTER = `${HOME}/code/works`
  const seen = nested(on, [OUTER, `${OUTER}/api`])
  seen.cwd = OUTER
  // The command leaves the shell in the inner checkout, on a new branch.
  seen.run = () => Object.assign(seen, { cwd: `${OUTER}/api`, branch: 'me/eng-4' })
  await $.tool.call({ tool: 'Bash', command: 'cd api && git switch -c me/eng-4' })
  expect(seen.work).toEqual({ ...shown(`${OUTER}/api`), branch: 'me/eng-4' })
})

test('a cd that cannot be read leaves the ones after it unknown until an absolute one', async ($, on) => {
  const OUTER = `${HOME}/code/mono`
  const [API, WEB] = [`${OUTER}/api`, `${OUTER}/web`]
  const seen = nested(on, [OUTER, API, WEB])
  seen.cwd = API

  await $.tool.call({ tool: 'Read', file_path: `${OUTER}/README.md` })
  await $.tool.call({ tool: 'Read', file_path: `${API}/src/a.ts` })
  for (const command of ['cd "my dir" && make; cd ..', 'for d in a b; do cd $d && make; cd ..; done', 'ls\ncd src && make\necho hi; cd ..']) {
    await $.tool.call({ tool: 'Bash', command })
    expect(seen.work).toEqual(shown(API))
  }
  await $.tool.call({ tool: 'Bash', command: 'cd $d; cd ~/code/mono/ && cd web' })
  expect(seen.work).toEqual(shown(WEB))
  await $.tool.call({ tool: 'Bash', command: `cd src && ls; cd ${OUTER} && ls` })
  expect(seen.work).toEqual(shown(OUTER))
  // One that leaves the folders followed does not undo the work before it.
  seen.cwd = OUTER
  await $.tool.call({ tool: 'Bash', command: 'cd api && make; cd /tmp' })
  expect(seen.work).toEqual(shown(API))
})

test('a session started outside the repos folder follows the repos inside its own folder, and back out', async ($, on) => {
  const OUTER = `${HOME}/work/platform`
  const [API, WEB] = [`${OUTER}/api`, `${OUTER}/web`]
  const seen = nested(on, [OUTER, API, WEB])
  seen.cwd = OUTER

  await $.tool.call({ tool: 'Bash', command: 'cd api && ls' })
  expect(seen.work).toEqual(shown(API))
  seen.cwd = API
  await $.tool.call({ tool: 'Bash', command: 'cd ../web && ls' })
  expect(seen.work).toEqual(shown(WEB))
  for (const back of ['..', OUTER, `${OUTER}/`]) {
    await $.tool.call({ tool: 'Bash', command: `cd ${back} && ls` })
    expect(seen.work).toEqual(shown(OUTER))
    await $.tool.call({ tool: 'Read', file_path: `${API}/src/a.ts` })
    expect(seen.work).toEqual(shown(API))
  }
  await $.tool.call({ tool: 'Read', file_path: `${WEB}/src/a.ts` })
  expect(seen.work).toEqual(shown(WEB))
})

test('a session on Windows follows a checkout inside another one', async ($, on) => {
  const OUTER = 'F:/code/platform'
  const seen = nested(on, [OUTER, `${OUTER}/api`, `${OUTER}/web`], [], true)
  seen.cwd = String.raw`F:\code\platform`

  await $.tool.call({ tool: 'Read', file_path: String.raw`F:\code\platform\src\a.ts` })
  expect(seen.work).toEqual(shown(OUTER))
  await $.tool.call({ tool: 'Read', file_path: String.raw`F:\code\platform\api\src\a.ts` })
  expect(seen.work).toEqual(shown(`${OUTER}/api`))
  await $.tool.call({ tool: 'Bash', command: 'cd web && ls' })
  expect(seen.work).toEqual(shown(`${OUTER}/web`))
})
