/**
 * Expand the bundled Unix command set next to the bundled Niubash.
 *
 * Niubash is a native shell, but the Unix utilities (`ls`, `cat`, `grep`, `sed`,
 * `awk`, …) live in its `winuxcmd` tree — verified by isolating `niu.exe` alone,
 * where every one of those commands reports "command not found". The upstream
 * archive stores 183 entry points as hard links to 7 binaries; shipping that tree
 * directly makes `npm pack` fail ("Exit handler never called"), so the package
 * carries `winuxcmd.tar.gz` and expands it into place on first use.
 *
 * Extraction is idempotent and best-effort: if the archive is missing or the
 * directory is not writable, discovery still returns the Niubash profile and the
 * shell runs with builtins only rather than failing the plugin.
 *
 * @module dsh-niubash/host/vendored
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Marker that proves the tree is fully expanded.
 *
 * `ls.exe` alone is not enough: an interrupted extraction can leave that one
 * file in place while the other 182 entries are missing, and it can even hold
 * partial bytes. `COMPLETE` is written only after `tar` exits successfully and
 * the marker binary is present, so its existence means the tree was verified
 * once as a whole.
 */
const COMPLETE = '.complete'

/** One binary whose absence means the tree is unusable. */
const MARKER = join('usr', 'bin', 'ls.exe')

/** Prefix of the scratch directory used while expanding. */
const SCRATCH = 'winuxcmd.expand-'

/** The `tar` shipped with Windows, falling back to PATH. */
function tarBinary(): string {
  const root = process.env.SystemRoot
  return root === undefined || root.length === 0 ? 'tar' : join(root, 'System32', 'tar.exe')
}

/**
 * Expand `vendor/winuxcmd.tar.gz` into `vendor/winuxcmd` when it is not already
 * there.
 *
 * @param vendorDir - absolute path of the package's `vendor` directory.
 * @returns the `winuxcmd` root when an expanded tree is available, else undefined.
 */
export function ensureVendoredCommands(vendorDir: string): string | undefined {
  const root = join(vendorDir, 'winuxcmd')
  clearExpansionScratch(vendorDir)
  if (existsSync(join(root, COMPLETE)) && existsSync(join(root, MARKER))) return root
  const archive = join(vendorDir, 'winuxcmd.tar.gz')
  if (!existsSync(archive)) return undefined
  // A previous attempt that was interrupted leaves an incomplete tree behind.
  // Expanding into a scratch directory and renaming it into place makes the
  // result all-or-nothing, so a half-written `usr/bin` can never be mistaken
  // for a finished install.
  const staging = join(vendorDir, `${SCRATCH}${process.pid}`)
  try {
    rmSync(staging, { recursive: true, force: true })
    mkdirSync(staging, { recursive: true })
    execFileSync(tarBinary(), ['-xzf', archive, '-C', staging], { stdio: 'ignore', windowsHide: true })
    if (!existsSync(join(staging, MARKER))) return undefined
    writeFileSync(join(staging, COMPLETE), `${archive}\n`, 'utf8')
    // Another process may have finished first; its tree is already complete.
    if (!existsSync(join(root, COMPLETE))) {
      rmSync(root, { recursive: true, force: true })
      renameSync(staging, root)
    }
  } catch {
    // Leave the profile usable with builtins only; discovery decides separately.
    rmSync(staging, { recursive: true, force: true })
    return undefined
  }
  return existsSync(join(root, COMPLETE)) && existsSync(join(root, MARKER)) ? root : undefined
}

/**
 * Remove scratch directories left behind by an interrupted expansion.
 *
 * @param vendorDir - absolute path of the package's `vendor` directory.
 */
export function clearExpansionScratch(vendorDir: string): void {
  try {
    for (const entry of readdirSync(vendorDir)) {
      if (!entry.startsWith(SCRATCH)) continue
      rmSync(join(vendorDir, entry), { recursive: true, force: true })
    }
  } catch {
    // Best effort: a directory locked by another process is swept next time.
  }
}
