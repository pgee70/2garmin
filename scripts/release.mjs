// Tags a release: bumps the version in package.json (+ lock), commits
// "Release x.y.z", creates tag vx.y.z and optionally pushes both — pushing the
// tag starts .github/workflows/release.yml, which builds and publishes the
// installers.
//
//   npm run release          ask for the version and tag the current commit
//   (git post-commit hook)   .githooks/post-commit runs this with --hook after
//                            every commit on main made from a terminal, and
//                            first asks whether a release is wanted at all
//
// The hook stays silent when there is no terminal to ask on (IDE commits,
// scripts, CI), during rebases and on branches other than main.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline/promises'
import tty from 'node:tty'
import { fileURLToPath } from 'node:url'
import { formatVersion, highestVersion, nextVersions, resolveVersion } from './release-version.mjs'

const RELEASE_BRANCH = 'main'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fromHook = process.argv.includes('--hook')

/** @param {string[]} args */
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const gitOk = (/** @type {string[]} */ ...args) => {
  try {
    return git(...args)
  } catch {
    return null
  }
}

/** Terminal to ask on: the hook has no stdin, so use the controlling terminal. */
function openTerminal() {
  if (!fromHook) {
    return process.stdin.isTTY ? { input: process.stdin, output: process.stdout } : null
  }
  if (process.platform === 'win32') return null
  try {
    const fd = fs.openSync('/dev/tty', 'r+')
    return { input: new tty.ReadStream(fd), output: new tty.WriteStream(fd) }
  } catch {
    return null // no controlling terminal (IDE, GUI client, script)
  }
}

function skipHook() {
  if (process.env.TWOGARMIN_RELEASING || process.env.CI) return true
  const gitDir = gitOk('rev-parse', '--git-dir')
  if (!gitDir) return true
  const busy = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']
  if (busy.some(f => fs.existsSync(path.resolve(root, gitDir, f)))) return true
  return gitOk('symbolic-ref', '--short', '-q', 'HEAD') !== RELEASE_BRANCH
}

async function main() {
  if (fromHook && skipHook()) return
  const term = openTerminal()
  if (!term) {
    if (!fromHook) {
      console.error('npm run release needs an interactive terminal.')
      process.exitCode = 1
    }
    return
  }
  const rl = readline.createInterface({ input: term.input, output: term.output })
  const say = (/** @type {string} */ text = '') => term.output.write(`${text}\n`)
  /** @param {string} question @param {boolean} fallback */
  const yesNo = async (question, fallback) => {
    const hint = fallback ? '[Y/n]' : '[y/N]'
    const answer = (await rl.question(`${question} ${hint} `)).trim().toLowerCase()
    return answer === '' ? fallback : answer.startsWith('y')
  }

  try {
    if (fromHook) {
      say()
      if (!(await yesNo('Tag this commit as a release (starts the release build)?', false))) return
    } else {
      const branch = gitOk('symbolic-ref', '--short', '-q', 'HEAD')
      if (
        branch !== RELEASE_BRANCH &&
        !(await yesNo(
          `You are on "${branch ?? 'a detached HEAD'}", not ${RELEASE_BRANCH}. Release anyway?`,
          false,
        ))
      )
        return
    }

    const dirty = git('status', '--porcelain', '--untracked-files=no')
    if (dirty) {
      say('There are uncommitted changes — commit or stash them, then run: npm run release')
      return
    }

    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    const tags = git('tag', '--list', 'v*').split('\n').filter(Boolean)
    const current = highestVersion([pkg.version, ...tags])
    if (!current) throw new Error(`package.json version "${pkg.version}" is not semantic`)
    const next = nextVersions(current)

    say(`Current version: ${formatVersion(current)}  (semantic versioning: MAJOR.MINOR.PATCH)`)
    say(`  patch  ${next.patch.padEnd(10)} bug fixes only`)
    say(`  minor  ${next.minor.padEnd(10)} new features, backwards compatible`)
    say(`  major  ${next.major.padEnd(10)} breaking changes`)

    /** @type {string} */
    let version
    for (;;) {
      const answer = await rl.question(
        `Release version — Enter for ${next.patch}, patch/minor/major, or a version: `,
      )
      const result = resolveVersion(answer, current, tags)
      if (!result.ok) {
        say(`  ${result.error}`)
        continue
      }
      if (result.kind === 'jump') {
        say(
          `  ${result.version} skips versions — after ${formatVersion(current)} come ${next.patch} (patch), ${next.minor} (minor) and ${next.major} (major).`,
        )
        if (!(await yesNo(`  Use ${result.version} anyway?`, false))) continue
      }
      if (result.kind === 'prerelease') {
        say(`  ${result.version} is a prerelease; it is published like any other release.`)
      }
      version = result.version
      break
    }

    if (!(await yesNo(`Bump package.json to ${version}, commit and tag v${version}?`, true))) return
    execFileSync('npm', ['version', version, '--message', 'Release %s'], {
      cwd: root,
      stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...process.env, TWOGARMIN_RELEASING: '1' },
      shell: process.platform === 'win32',
    })
    say(`Tagged v${version}.`)

    const branch = gitOk('symbolic-ref', '--short', '-q', 'HEAD')
    const remote = gitOk('remote') ? 'origin' : null
    if (!remote || !branch) {
      say(`Push when ready:  git push --follow-tags`)
      return
    }
    if (
      await yesNo(
        `Push ${branch} and v${version} to ${remote} now to start the release build?`,
        true,
      )
    ) {
      execFileSync('git', ['push', '--atomic', remote, branch, `v${version}`], {
        cwd: root,
        stdio: ['ignore', 'inherit', 'inherit'],
      })
      const url = gitOk('remote', 'get-url', remote)
      const repo = url?.match(/github\.com[:/](.+?)(?:\.git)?$/)?.[1]
      say(
        repo
          ? `Release build started: https://github.com/${repo}/actions — installers appear at https://github.com/${repo}/releases/tag/v${version}`
          : 'Pushed; the release build has started.',
      )
    } else {
      say(`Not pushed. Push when ready:  git push --atomic ${remote} ${branch} v${version}`)
    }
  } finally {
    rl.close()
    if (fromHook) {
      term.input.destroy()
      term.output.destroy()
    }
  }
}

main().catch(error => {
  console.error(`release: ${error instanceof Error ? error.message : error}`)
  // a failing post-commit hook cannot undo the commit; don't make it look fatal
  process.exitCode = fromHook ? 0 : 1
})
