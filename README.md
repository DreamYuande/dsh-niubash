# dsh-niubash

> A **file-sandboxed bash** for DeepSeek Harness (DSH) on Windows.
> Replaces `pwsh` with native Niubash while keeping every official terminal behavior.

[中文](README.zh.md) · [Design](docs/DESIGN.md) · [Changelog](CHANGELOG.md)

---

## Why this exists

Two problems stack up on Windows.

**First**, quoting PowerShell is hard for models, so people install Git Bash / MSYS2 and swap the terminal shell. **Then** they hit the second wall:

**cygwin-family runtimes cannot start under a Windows restricted token.**

```
*** fatal error - NtCreateDirectoryObject(\BaseNamedObjects\msys-2.0S5-…): 0xC0000022
0xC0000022 = STATUS_ACCESS_DENIED
```

cygwin must create a named shared-memory directory in the global object namespace during startup, and DSH's Windows sandbox is exactly that restricted token. The two are mutually exclusive:

| Token | Result |
|---|---|
| Official `WRITE_RESTRICTED` + restricting SIDs | cygwin bash dies in the loader |
| Current-user SID added back to the restricting list | bash runs, but **writes outside the workspace succeed** — the sandbox is effectively defeated |
| Above, dropped to Low integrity | dies at `BaseNamedObjects` again |

That is why DSH upstream sets `bash-sandbox` to `disabled` on win32 in `dsh-base/cordis.patch.yml`, and why every third-party bash plugin has to ship "runs outside the sandbox, and says so".

**This project changes the runtime instead of working around the sandbox.**

[Niubash](https://github.com/unixwin/niubash) is a native Windows bash implementation written in Rust (engine: rubash). It does not need cygwin's named shared memory, so it starts fine inside the ACL sandbox — and its writes are still denied. **Bash syntax and real file confinement, at the same time.**

## Measured

Same ACL runner, same `workspace-write` mode, same machine:

| Program | Starts | Writes inside workspace | Writes outside workspace |
|---|---|---|---|
| cygwin `bash.exe` | ❌ `0xC0000022` | — | — |
| `cmd.exe` | ✅ | ✅ | ❌ access denied |
| **Niubash `niu.exe`** | ✅ | ✅ | ❌ `Permission denied` |

Under `read-only` niu also runs normally and is denied every write.

Feature coverage verified inside the sandbox: pipelines, `$()` substitution, `$((…))` arithmetic, arrays, loops, subshells, globbing, append redirection, exit-code propagation.

## Install

```powershell
# 1. Get Niubash (portable tarball is enough; no installer needed)
#    https://github.com/unixwin/niubash/releases  → niubash-win-x64.tar.gz

# 2. Install the plugin
dsh plugin --profile desktop add dsh-niubash

# 3. Restart DSH, then Settings → General → Terminal tool → point Shell at niu.exe
```

A new session's tool list contains `bash` and no `pwsh`.

## Sandbox behavior

| Session mode | niubash profile | git / msys2 / cygwin profile |
|---|---|---|
| `workspace-write` | **confined**, writes limited to workspace + temp | runs unconfined, result carries `[compat: …]` |
| `read-only` | **confined**, every write denied | refused outright |
| `danger-full-access` | not wrapped | not wrapped |

Confinement depends on the profile family and on `ctx.sandbox` being available. Only native Niubash can be wrapped: a cygwin profile cannot start under the token, so wrapping it would only make commands fail silently.

## How it compares

| | Shell the agent gets on Windows | Configurable? | Sandboxed after the swap? |
|---|---|---|---|
| **Codex** | PowerShell ([hardcoded](https://github.com/openai/codex/blob/main/codex-rs/shell-command/src/shell_detect.rs)) | No; only via [launch-from-bash + AGENTS.md](https://github.com/openai/codex/discussions/3580) or a source fork | Sandbox stays, but the agent is stuck on PS |
| **Claude Code** | Supports `CLAUDE_CODE_GIT_BASH_PATH` | Yes, officially | Yes |
| **DSH as shipped** | `pwsh-sandbox` | `bash-sandbox` is disabled on win32 | Yes (but no bash) |
| **This plugin** | **Niubash** | Plugin-level replacement, no DSH changes | **Yes, measured** |

Codex's request for a configurable Windows shell ([#16579](https://github.com/openai/codex/issues/16579)) has 69 👍 and a working PR, but the repo restricts PR creation to collaborators, so it stays open.

## Relationship to the original project

Based on [riverzhou/dsh-gitbash-new](https://github.com/riverzhou/dsh-gitbash-new) (`@riverzh/dsh-gitbash` v0.2.8). The profile discovery, settings row, job registry, rendering, and the whole test suite are inherited.

The changes are concentrated in the "can this be confined?" layer:

- new `niubash` flavor (discovery, PATH layout, `profileFromPath` branch)
- optional `argvOverride` in the executor, so the caller can `ctx.sandbox.confine` before spawning
- the tool decides per profile family whether to wrap; `sandbox.mode` is no longer hardcoded
- tool description and result wording follow the actual capability

Existing `git` / `msys2` / `cygwin` profiles behave exactly as before.

## Version support

`package.json` deliberately **declares no `engines.dsh` floor**: only **DSH 0.3.0-rc.1** has been verified on real hardware, and a hard floor would reject versions that may work fine.

**Other versions are untested.**

On any other DSH version, verify these three things yourself:

1. a new session's tool list has `bash` and no `pwsh`
2. `bash -c 'echo ok'` actually runs
3. writes outside the workspace are denied in a `workspace-write` session

(The upstream project's contract baseline is DSH 0.2.2-rc.3. With no floor declared, `pnpm compatcheck` only checks contract strings and no longer gates the runtime version.)

## License

GPL-3.0-only. See [LICENSE](LICENSE).

```
Copyright (C) 2026 River Zhou          (original dsh-gitbash)
Copyright (C) 2026 梦中缘德             (Niubash support, sandbox confinement)
```

GPL-3.0 is copyleft: distributing a derivative requires the same license, these notices, and source availability. Private use is unrestricted.

## Known limits

- Niubash is a rubash-based compatible implementation, not GNU bash. Day-to-day commands and the features listed above work; exotic corners (certain `trap` interactions, some job-control edges) may differ.
- The settings row's compatibility warning still uses the old compat wording and is not yet split per profile family.
