# dsh-niubash

> 给 DeepSeek Harness（DSH）一个**在 Windows 上真正被文件沙盒约束的 bash**。
> 用原生 Niubash 取代 pwsh，同时保留 DSH 官方终端工具的全部行为。

[English](README.en.md) · [设计文档](docs/DESIGN.md) · [更新记录](CHANGELOG.md)

---

## 为什么需要它

Windows 上的 AI Agent 有个老问题：模型写 PowerShell 语法容易翻车。于是很多人装 Git Bash / MSYS2 把终端换成 bash——紧接着撞上第二个问题：

**cygwin 系运行时无法在 Windows 受限令牌下启动。**

```
*** fatal error - NtCreateDirectoryObject(\BaseNamedObjects\msys-2.0S5-…): 0xC0000022
0xC0000022 = STATUS_ACCESS_DENIED
```

cygwin 启动时必须往全局命名对象空间里创建共享内存目录，而 DSH 的 Windows 沙盒用的正是 `WRITE_RESTRICTED` 受限令牌。两者互斥：

| 令牌 | 结果 |
|---|---|
| 官方受限令牌（`WRITE_RESTRICTED` + restricting SIDs） | cygwin bash 在 loader 阶段就崩 |
| 把当前用户 SID 加回 restricting 列表 | bash 能跑，但**工作区外也能写**，沙盒被实质击穿 |
| 再降到 Low 完整性 | 又死在 `BaseNamedObjects` |

所以 DSH 官方在 `dsh-base/cordis.patch.yml` 里直接把 `bash-sandbox` 在 win32 上 `disabled` 了，第三方 bash 插件也只能以"沙盒外运行 + 明确标注"的方式交付。

**本项目的做法：换掉运行时，而不是绕开沙盒。**

[Niubash](https://github.com/unixwin/niubash) 是 Rust 写的原生 Windows bash 实现（引擎 rubash），不依赖 cygwin 的命名共享内存。把它放进 DSH 的 ACL 沙盒里，命令能正常启动，写入照样被拒绝——**bash 语法和文件沙盒第一次同时成立。**

## 实测

同一个 ACL runner、同一个 `workspace-write` 模式、同一台机器：

| 被执行的程序 | 启动 | 写工作区内 | 写工作区外 |
|---|---|---|---|
| cygwin `bash.exe` | ❌ `0xC0000022` | — | — |
| `cmd.exe` | ✅ | ✅ | ❌ 拒绝访问 |
| **Niubash `niu.exe`** | ✅ | ✅ | ❌ `Permission denied` |

`read-only` 模式下 niu 同样正常运行、同样禁止写入。

功能覆盖（均在沙盒内验证）：管道、命令替换 `$()`、算术 `$((…))`、数组、循环、子 shell、通配、重定向追加、退出码传播。

## 安装

```powershell
# 1. 装 Niubash（便携包即可，无需安装器）
#    https://github.com/unixwin/niubash/releases  → niubash-win-x64.tar.gz

# 2. 装插件
dsh plugin --profile desktop add dsh-niubash

# 3. 重启 DSH，在 设置 → 通用 → 终端工具 里把 Shell 指向 niu.exe
```

装好后新会话的工具目录里只有 `bash`，没有 `pwsh`。

## 沙盒行为

| 会话模式 | niubash profile | git / msys2 / cygwin profile |
|---|---|---|
| `workspace-write` | **在沙盒内**，只能写工作区和临时区 | 沙盒外运行，结果带 `[compat: …]` |
| `read-only` | **在沙盒内**，写操作被拒绝 | 直接拒绝执行 |
| `danger-full-access` | 不包裹，直接执行 | 直接执行 |

是否 confine 取决于 profile 家族与 `ctx.sandbox` 是否可用。只有原生 Niubash 能被包裹：cygwin 系在受限令牌下起不来，强行包裹只会让命令静默失败。

## 和别家比

| | Windows 上 agent 用什么 shell | 能换吗 | 换了还有沙盒吗 |
|---|---|---|---|
| **Codex** | PowerShell（[源码硬编码](https://github.com/openai/codex/blob/main/codex-rs/shell-command/src/shell_detect.rs)） | 官方不支持；只能靠 [从 bash 启动 + AGENTS.md 约束](https://github.com/openai/codex/discussions/3580)，或 fork 源码 | 沙盒在，但 agent 只能用 PS |
| **Claude Code** | 支持 `CLAUDE_CODE_GIT_BASH_PATH` | 官方支持 | 有 |
| **DSH 原状** | `pwsh-sandbox` | `bash-sandbox` 在 win32 被禁用 | 有（但没有 bash） |
| **本项目** | **Niubash** | 插件级替换，不改 DSH 源码 | **有，实测生效** |

关于 Codex 那条补充一句：它要求自定义 shell 的 issue（[#16579](https://github.com/openai/codex/issues/16579)）有 69 个赞、PR 都写好了，但因为仓库限制非协作者无法提交，至今悬着。

## 和原项目的关系

本项目基于 [riverzhou/dsh-gitbash-new](https://github.com/riverzhou/dsh-gitbash-new)（`@riverzh/dsh-gitbash` v0.2.8），沿用其 profile 发现、设置页、jobs、结果渲染与全部测试骨架。

改动集中在"能否 confine"这一层：

- 新增 `niubash` flavor（发现、PATH 布局、`profileFromPath` 分支）
- `executor` 增加可选 `argvOverride`，让调用方先 `ctx.sandbox.confine` 再 spawn
- 工具执行路径按 profile 家族决定是否包裹，结果里的 `sandbox.mode` 不再硬编码
- tool description 与结果文案按实际能力措辞

原 `git` / `msys2` / `cygwin` profile 的行为完全不变。

## 许可

GPL-3.0-only。见 [LICENSE](LICENSE)。

```
Copyright (C) 2026 River Zhou          (original dsh-gitbash)
Copyright (C) 2026 梦中缘德             (Niubash support, sandbox confinement)
```

GPL-3.0 是 copyleft：分发衍生作品时必须同样以 GPL-3.0 授权、保留上述版权声明并提供源码。私下使用不受任何限制。

## 版本支持

`package.json` **不声明 `engines.dsh` 下限**，任何 DSH 版本都会尝试装载。这是有意的：本插件只在 **DSH 0.3.0-rc.1** 上做过真机验证，写死一个下限反而会拒掉可能完全可用的版本。

**其他版本未测试。**

装在其他 DSH 版本上，请自行确认这三点：

1. 新会话的工具目录里只有 `bash`、没有 `pwsh`
2. `bash -c 'echo ok'` 能真实执行
3. `workspace-write` 会话里写工作区外被拒绝

（上游原项目 `dsh-gitbash` 的契约核对基线是 DSH 0.2.2-rc.3；`pnpm compatcheck` 在没有下限时只做契约字符串核对，不再拦截运行时版本。）

## 已知边界

- Niubash 是基于 rubash 的兼容实现，不是 GNU bash。日常命令与上面列出的特性都正常，冷门语法（某些 `trap`、作业控制的边角）可能有差异。
- 设置页的兼容性提示目前仍按旧的 compat 语义显示，未按 profile 家族细分。
