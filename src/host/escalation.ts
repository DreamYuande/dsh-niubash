/**
 * Sandbox escalation semantics, mirrored from `@deepseek-ai/dsh-sandbox`.
 *
 * The plugin cannot import the official package (third-party plugins do not get
 * the host's node_modules), so the small, stable decision surface is reproduced
 * here verbatim: the closed target vocabulary, the strictly-wider ladder, the
 * argument pairing, the model-facing markers, and the fail-closed approval
 * sequence. `scripts/compatcheck.mjs` asserts the strings against the deployed
 * runtime when available.
 */
import type { ApprovalServiceLike, AgentLike, ToolExecutionLike } from './types.ts'
import {
  SANDBOX_ESCALATION_CANCELLED,
  SANDBOX_ESCALATION_INVALID_ARGUMENT,
  SANDBOX_ESCALATION_REJECTED,
  SANDBOX_ESCALATION_UNAVAILABLE,
  sandboxEscalationError,
} from './errors.ts'

export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'

/** The closed escalation-target vocabulary. */
export const ESCALATION_TARGETS: readonly SandboxMode[] = ['workspace-write', 'danger-full-access']

/** What a call whose effective mode is the key may escalate to. */
export const WIDER_MODES: Record<string, readonly SandboxMode[]> = {
  'read-only': ['workspace-write', 'danger-full-access'],
  'workspace-write': ['danger-full-access'],
}

/** Validate the `sandbox_permissions` ⇔ `justification` pairing. */
export function validateEscalationArgs(
  sandboxPermissions: string | undefined,
  justification: string | undefined,
  allowPaths?: readonly string[] | undefined,
): void {
  // `allow_paths` is a second, independent reason for a justification: it pairs
  // with a path-level grant rather than a mode change.
  const pathRequest = allowPaths !== undefined && allowPaths.length > 0
  if (sandboxPermissions !== undefined && justification === undefined) {
    throw sandboxEscalationError(
      'invalid escalation: sandbox_permissions requires a justification',
      SANDBOX_ESCALATION_INVALID_ARGUMENT,
    )
  }
  if (justification !== undefined && sandboxPermissions === undefined && !pathRequest) {
    throw sandboxEscalationError(
      'invalid escalation: justification is only valid together with sandbox_permissions or allow_paths',
      SANDBOX_ESCALATION_INVALID_ARGUMENT,
    )
  }
  if (justification !== undefined && justification.trim().length === 0) {
    throw sandboxEscalationError(
      'invalid justification: expected a non-empty sentence',
      SANDBOX_ESCALATION_INVALID_ARGUMENT,
    )
  }
}

/**
 * Validate the `allow_paths` request.
 *
 * `allow_paths` is the path-level counterpart of `sandbox_permissions`: instead
 * of widening the mode for the whole session, it asks for one directory to join
 * the writable roots of the calling session after the user approves. It always
 * needs a justification, and every entry must be an absolute Windows path — a
 * relative path would be resolved against the host cwd, which is not what the
 * model meant.
 *
 * @param paths - requested directories, or undefined when absent.
 * @param justification - the paired user-facing reason.
 */
export function validateAllowPaths(
  paths: readonly string[] | undefined,
  justification: string | undefined,
): void {
  if (paths === undefined) return
  if (justification === undefined) {
    throw sandboxEscalationError(
      'invalid allow_paths: allow_paths requires a justification',
      SANDBOX_ESCALATION_INVALID_ARGUMENT,
    )
  }
  if (paths.length === 0) {
    throw sandboxEscalationError(
      'invalid allow_paths: expected at least one absolute directory',
      SANDBOX_ESCALATION_INVALID_ARGUMENT,
    )
  }
  for (const entry of paths) {
    if (typeof entry !== 'string' || !/^[A-Za-z]:[\\/]/.test(entry)) {
      throw sandboxEscalationError(
        `invalid allow_paths entry: expected an absolute Windows path, got ${JSON.stringify(entry)}`,
        SANDBOX_ESCALATION_INVALID_ARGUMENT,
      )
    }
  }
}

/** The model-facing denial marker. */
export function sandboxDenialMarker(mode: SandboxMode): string {
  return `[sandbox: file access denied under ${mode} mode]`
}

/** The same-turn escalation hint. */
export function escalationHintMarker(subject: string): string {
  return `[sandbox: escalation available — retry this exact ${subject} once with sandbox_permissions (the narrowest wider mode that suffices) + justification; the approval prompt asks the user]`
}

/** The `sandbox_permissions` parameter description. */
export function sandboxPermissionsDescription(subject: string): string {
  return `The narrowest wider sandbox mode for a one-shot retry of the exact ${subject} the sandbox just denied; the retry asks the user for approval.`
}

/**
 * The localized escalation approval text, mirrored from
 * `@deepseek-ai/dsh-sandbox` 0.2.2 (`escalationDisplayReason`). DSH ships eight
 * locales; a request that carries only en/zh leaves every other UI language on
 * the English fallback. The audit reason (`reason`) stays locale-neutral.
 */
export function escalationDisplayReason(mode: string, justification: string): Record<'en' | 'zh' | 'ja' | 'es' | 'fr' | 'de' | 'ru' | 'pt', string> {
  return {
    en: `Allow this operation with ${mode} permissions: ${justification}`,
    zh: `允许本次操作使用 ${mode} 权限：${justification}`,
    ja: `${mode} 権限でこの操作を許可します：${justification}`,
    es: `Permitir esta operación con permisos ${mode}: ${justification}`,
    fr: `Autoriser cette opération avec les permissions ${mode} : ${justification}`,
    de: `Diesen Vorgang mit ${mode}-Berechtigungen zulassen: ${justification}`,
    ru: `Разрешить эту операцию с правами ${mode}: ${justification}`,
    pt: `Permitir esta operação com permissões ${mode}: ${justification}`,
  }
}

/** The approval ingredients this tool supplies. */
export interface EscalationApproval {
  approver: ApprovalServiceLike | undefined
  agent: AgentLike | undefined
  callId: string
  toolName: string
  signal?: AbortSignal
}

/** One escalation request. */
export interface EscalationRequest {
  requestedMode: string
  justification: string
  effectiveMode: SandboxMode
  subject: string
}

/**
 * Ask the user to add directories to this session's writable roots.
 *
 * Unlike {@link approveEscalation} this does not change the session mode: the
 * sandbox keeps `workspace-write`, and the approved directories join the
 * allowlist through `ctx.sandboxPolicy.registerWritableRoot`. Fails closed on
 * anything but `allowed-once`.
 *
 * @param directories - absolute directories the caller wants to write.
 * @param justification - the paired, user-facing reason.
 * @param approval - approver, agent, call routing and cancellation signal.
 */
export async function approveWritableRoots(
  directories: readonly string[],
  justification: string,
  approval: EscalationApproval,
): Promise<void> {
  if (approval.approver === undefined) {
    throw sandboxEscalationError(
      'granting extra writable directories requires approval, but no approval service is composed',
      SANDBOX_ESCALATION_UNAVAILABLE,
    )
  }
  if (approval.agent === undefined) {
    throw sandboxEscalationError(
      'granting extra writable directories requires approval, but the call has no agent to route it through',
      SANDBOX_ESCALATION_UNAVAILABLE,
    )
  }
  const list = directories.join(', ')
  const outcome = await approval.approver.request({
    agent: approval.agent,
    toolName: approval.toolName,
    callId: approval.callId,
    reason: `grant write access to ${list}: ${justification}`,
    displayReason: {
      en: `Allow writing to ${list} for this session: ${justification}`,
      zh: `允许本次会话写入 ${list}：${justification}`,
      ja: `${list} への書き込みをこのセッションで許可します：${justification}`,
      es: `Permitir escritura en ${list} para esta sesión: ${justification}`,
      fr: `Autoriser l’écriture dans ${list} pour cette session : ${justification}`,
      de: `Schreibzugriff auf ${list} für diese Sitzung zulassen: ${justification}`,
      ru: `Разрешить запись в ${list} для этого сеанса: ${justification}`,
      pt: `Permitir escrita em ${list} nesta sessão: ${justification}`,
    },
    ...approval.signal !== undefined ? { signal: approval.signal } : {},
  })
  if (outcome !== 'allowed-once') {
    throw sandboxEscalationError(
      `write access to ${list} was not approved (${outcome})`,
      outcome === 'rejected' ? SANDBOX_ESCALATION_REJECTED : SANDBOX_ESCALATION_CANCELLED,
    )
  }
}

/**
 * Resolve a sandbox escalation before execution. Repeating the effective mode
 * needs no approval; a strictly wider mode asks the human. Anything else fails
 * closed before the command runs.
 */
export async function approveEscalation(
  request: EscalationRequest,
  approval: EscalationApproval,
): Promise<SandboxMode> {
  const { requestedMode: mode, effectiveMode, justification, subject } = request
  if (mode === effectiveMode) return effectiveMode
  if (!(WIDER_MODES[effectiveMode] ?? []).includes(mode as SandboxMode)) {
    throw sandboxEscalationError(
      `sandbox escalation to "${mode}" is not strictly wider than this call's current "${effectiveMode}" mode`,
      SANDBOX_ESCALATION_INVALID_ARGUMENT,
    )
  }
  if (approval.approver === undefined) {
    throw sandboxEscalationError(
      `sandbox escalation to "${mode}" requires approval, but no approval service is composed`,
      SANDBOX_ESCALATION_UNAVAILABLE,
    )
  }
  if (approval.agent === undefined) {
    throw sandboxEscalationError(
      `sandbox escalation to "${mode}" requires approval, but the call has no agent to route it through`,
      SANDBOX_ESCALATION_UNAVAILABLE,
    )
  }
  const outcome = await approval.approver.request({
    agent: approval.agent,
    toolName: approval.toolName,
    callId: approval.callId,
    reason: `escalate sandbox to ${mode}: ${justification}`,
    displayReason: escalationDisplayReason(mode, justification),
    ...approval.signal !== undefined ? { signal: approval.signal } : {},
  })
  switch (outcome) {
    case 'allowed-once':
      return mode as SandboxMode
    case 'rejected':
      throw sandboxEscalationError(
        `the user rejected escalating this ${subject} to "${mode}"; it stays denied, so stop and explain instead of working around it`,
        SANDBOX_ESCALATION_REJECTED,
      )
    case 'cancelled':
      // A cancelled call keeps its own cancellation so the registry records
      // it as aborted instead of a sandbox error (DSH 0.2.2-rc.3).
      approval.signal?.throwIfAborted()
      throw sandboxEscalationError(
        `approval for escalating to "${mode}" was cancelled`,
        SANDBOX_ESCALATION_CANCELLED,
      )
    case 'unavailable':
      throw sandboxEscalationError(
        `sandbox escalation to "${mode}" requires approval, but no approval channel is available`,
        SANDBOX_ESCALATION_UNAVAILABLE,
      )
    default:
      throw new Error(`unknown approval outcome: ${String(outcome)}`)
  }
}

/** Build the approval ingredients for one tool execution. */
export function approvalFor(exec: ToolExecutionLike, approver: ApprovalServiceLike | undefined): EscalationApproval {
  return {
    approver,
    agent: exec.agent,
    callId: exec.callId,
    toolName: 'bash',
    signal: exec.signal,
  }
}
