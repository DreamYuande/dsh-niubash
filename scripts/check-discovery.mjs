/**
 * Print what discovery would pick on this machine.
 *
 * Run from a real file so `import.meta.url` inside the built module resolves to
 * `lib/index.js` (an `--eval` context breaks the bundled-Niubash lookup).
 */
import { discoverBash, bundledNiuPath } from '../lib/index.js'

console.log('bundledNiuPath :', bundledNiuPath() ?? '(not found)')
const r = discoverBash({ full: true })
console.log('recommended    :', r.recommended ? `${r.recommended.flavor} | ${r.recommended.path}` : '(none)')
console.log('candidates     :')
r.candidates.forEach((c, i) => console.log(`  ${i} ${c.flavor.padEnd(8)} ${c.valid ? 'valid  ' : 'INVALID'} ${c.path}`))
