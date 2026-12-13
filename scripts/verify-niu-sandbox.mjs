/**
 * End-to-end verification of the Niubash + DSH-sandbox path, without touching
 * any DSH profile.
 *
 * It drives the built plugin (`lib/index.js`) exactly as the host does —
 * profile resolution, environment composition, then execution — and substitutes
 * the real DSH ACL runner for `ctx.sandbox.confine`, so the argv the plugin
 * builds is the argv the restricted token actually receives.
 *
 * Run: node scripts/verify-niu-sandbox.mjs <niu.exe>
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { composeEnv, createBashExecution, profileFromPath } from '../lib/index.js'
import { createRealSubprocess } from '../tests/helpers/real-subprocess.mjs'

const DSH_ROOT = 'C:/Users/lenovo/AppData/Local/Programs/DeepSeek Harness'
const ELECTRON = `${DSH_ROOT}/DeepSeek Harness.exe`
const RUNNER = `${DSH_ROOT}/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-sandbox-windows-acl/lib/runner.js`

const niuPath = process.argv[2]
if (niuPath === undefined || !existsSync(niuPath)) {
  console.error('usage: node scripts/verify-niu-sandbox.mjs <path-to-niu.exe>')
  process.exit(2)
}

const workspace = process.cwd()
const tempRoot = mkdtempSync(join(tmpdir(), 'niu-verify-'))
let failures = 0

/** Assert one labelled condition and report it. */
function check(label, ok, detail = '') {
  if (ok) {
    console.log(`  PASS  ${label}`)
  } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === '' ? '' : ` — ${detail}`}`)
  }
}

/** Run one command through the plugin executor, optionally confined. */
async function run(profile, command, mode) {
  const env = composeEnv(profile, process.env, undefined, [])
  // The DSH runner is a Node program hosted by the desktop Electron binary;
  // the same contract the provider's ConfinedArgv carries.
  const argvOverride = mode === undefined
    ? undefined
    : [
        ELECTRON, RUNNER,
        '--workspace', workspace,
        '--temp', tempRoot,
        '--mode', mode,
        '--',
        niuPath, '-c', command,
      ]
  const execution = createBashExecution(createRealSubprocess(), profile, {
    command,
    cwd: workspace,
    env: mode === undefined ? env : { ...env, ELECTRON_RUN_AS_NODE: '1' },
    onExpiry: 'kill',
    timeoutMs: 60_000,
    ...argvOverride === undefined ? {} : { argvOverride },
  })
  return execution.result()
}

console.log('\n== 1. profile resolution ==')
const resolved = profileFromPath(niuPath, 'auto')
check('niubash profile resolves', resolved.profile !== undefined, resolved.problem ?? '')
const profile = resolved.profile
if (profile === undefined) {
  rmSync(tempRoot, { recursive: true, force: true })
  process.exit(1)
}
check('flavor is niubash', profile.flavor === 'niubash', profile.flavor)
check('profile is valid', profile.valid === true)
console.log(`         root=${profile.root}`)

console.log('\n== 2. environment composition ==')
const env = composeEnv(profile, process.env, undefined, [])
check('no MSYSTEM is injected', env.MSYSTEM === undefined)
check('PATH starts with the niu root', (env.PATH ?? '').toLowerCase().startsWith(profile.root.toLowerCase()))
// Match Git for Windows' own directories only: a substring test would also
// flag `C:\Program Files\GitHub CLI`.
const gitBin = (env.PATH ?? '').split(';').filter(e => /[\\/]program files[\\/]git[\\/]/i.test(e))
check('no Git for Windows bin dirs on PATH', gitBin.length === 0, gitBin.join('; '))

console.log('\n== 3. unconfined baseline ==')
const plain = await run(profile, 'echo NIU_PLAIN_OK; printf "c\\na\\nb\\n" | sort | tr "\\n" "-"', undefined)
check('exit 0', plain.exitCode === 0, String(plain.exitCode))
check('stdout has marker', plain.stdout.text.includes('NIU_PLAIN_OK'))
check('pipeline works', plain.stdout.text.includes('a-b-c-'))

console.log('\n== 4. confined under workspace-write ==')
const inside = await run(profile, 'echo inside > verify_inside.txt; echo WROTE_INSIDE', 'workspace-write')
check('confined call exits 0', inside.exitCode === 0, String(inside.exitCode))
check('write INSIDE workspace succeeds', existsSync(join(workspace, 'verify_inside.txt')))
rmSync(join(workspace, 'verify_inside.txt'), { force: true })

const outsideTarget = join(workspace, '..', '_niu_verify_outside.txt')
rmSync(outsideTarget, { force: true })
const outside = await run(profile, 'echo out > ../_niu_verify_outside.txt; echo done', 'workspace-write')
check('write OUTSIDE workspace is denied', !existsSync(outsideTarget))
check('denial surfaces on stderr or shell report',
  /permission denied|access is denied/i.test(`${outside.stdout.text}${outside.stderr.text}`),
  JSON.stringify(outside.stderr.text.slice(0, 160)))

console.log('\n== 5. confined under read-only ==')
const roTarget = join(workspace, 'verify_ro.txt')
rmSync(roTarget, { force: true })
const ro = await run(profile, 'echo ro > verify_ro.txt; echo RO_DONE', 'read-only')
check('read-only write is denied', !existsSync(roTarget))
check('read-only command still runs and reports',
  ro.exitCode === 0 || /permission denied|access is denied/i.test(`${ro.stdout.text}${ro.stderr.text}`),
  `exit=${ro.exitCode}`)

rmSync(tempRoot, { recursive: true, force: true })
console.log(`\n== result: ${failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`} ==\n`)
process.exit(failures === 0 ? 0 : 1)
