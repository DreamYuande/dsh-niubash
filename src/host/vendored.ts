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
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

/** Marker that proves the tree is fully expanded. */
const MARKER = join('usr', 'bin', 'ls.exe')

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
  if (existsSync(join(root, MARKER))) return root
  const archive = join(vendorDir, 'winuxcmd.tar.gz')
  if (!existsSync(archive)) return undefined
  try {
    mkdirSync(root, { recursive: true })
    execFileSync(tarBinary(), ['-xzf', archive, '-C', root], { stdio: 'ignore', windowsHide: true })
  } catch {
    // Leave the profile usable with builtins only; discovery decides separately.
    return undefined
  }
  return existsSync(join(root, MARKER)) ? root : undefined
}
