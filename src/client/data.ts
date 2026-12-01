import { activeCopy } from './copy.ts'
/**
 * The war map's shared store: an SSE channel (`/warroom/api/events`) drives
 * immediate refreshes when the board revision moves, with a slow safety poll
 * as the fallback for transports without EventSource. One module-level
 * singleton while any component subscribes (useSyncExternalStore). Writes are
 * server-side (tools); the client is a projection — the operating-form
 * decision the sovereign made.
 * @module dsh-plugin-warroom/client/data
 */

import { useSyncExternalStore } from 'react'

export interface BoardTroop {
  childId: string
  label: string
  unit: string
  front: string
  recalled: boolean
  settled: boolean
  lastReport: string | null
}

export interface BoardEvidence {
  checks: Array<{ item: string; passed: boolean }>
  tests?: { command: string; exitCode: number; passed: number; failed: number }
  diffstat?: string
  files?: string[]
  shots?: Array<{ before: string; after: string; caption?: string }>
}

export interface BoardReport { ts: string; from: string; text: string; evidence: BoardEvidence | null; testsTrail: string | null; shotsNote: string | null }
export interface BoardComment { ts: string; from: string; text: string }
export interface BoardDeliverable { kind: string; summary: string; detail: string | null; ts: string }
export type BoardQuality = 'common' | 'fine' | 'rare' | 'epic' | 'legendary'

/** One commander attempt (执行会话) — the unit of the 进行中/已完成/已失败 columns. */
export interface BoardAttempt {
  id: string
  n: number
  sessionId: string
  startedAt: string
  endedAt: string | null
  outcome: 'failed' | 'reported' | 'succeeded' | null
  /** V9.11 R2 执行卡实时活动（宿主 session/event → 动词；仅 live attempt 携带，
   * label 宿主侧单点计算——双皮肤同词）。无追踪/已结束为 undefined。 */
  activity?: { verb: string; label: string; ts: string } | null
}

/** One sovereign command (命令区的卡片). */
export interface BoardCommand {
  commandId: string
  text: string
  /** V15 战线命名（舰长下达时可选；null=旧命令/未命名，战线名回落命令原文）。 */
  name?: string | null
  createdAt: string
  status: 'draft' | 'received' | 'talking' | 'approved' | 'cancelled'
  staffSessionId: string | null
  taskId: string | null
  cancelledReason: string | null
  /** V5 档位账本（未分诊为 null）。 */
  grade: 'L0' | 'L1' | 'L2' | null
  gradeReason: string | null
  gradeConfidence: number | null
  regrades: number
  /** V5-R3 计划态（未呈报为 null）。 */
  plan: { text: string; status: 'pending' | 'approved' | 'rejected'; decidedAt: string | null } | null
  /** V9.2 定时下达（未定时为 null；dispatchedAt 空 = 待发，nextRunAt 为下次触发）。 */
  schedule: { cron: string; dispatchedAt: string | null; nextRunAt: string | null } | null
  /** V10 战线链身份（服务端 foldChains 单点计算；初代也给对象，generation=1）。 */
  chain: { generation: number; rootId: string; length: number; hueSlot: number }
  /** V17 归档（未入档为 null）：宿主会话已 archiveSession 的账面痕迹。 */
  archived?: { at: string; sessions: string[] } | null
  /** V10 续接意图（初代为 null）。 */
  continuation: { mode: 'deepen' | 'retry' | 'pivot' } | null
  /** D23 澄清协议（2026-09-08，无挂澄清为 null）：pending=等舰长答复；round 由 fold 推导。
   *  V21.4 选择题式：options 逐问选项（开放问 []，旧日志缺省 undefined）——渲染层据此给选项组。 */
  clarification?: { questions: string[]; options?: string[][]; round: number; status: 'pending' | 'answered'; answer: string | null } | null
  /** D23 第四刀会议室时间轴（2026-09-08，无史为 null）：全轮问答史（每轮 requested 追加、
   *  answered 回填答复）——会议室区「聊到哪了」的数据面，读投影。 */
  clarificationRounds?: Array<{ round: number; questions: string[]; options?: string[][]; answer: string | null; requestedAt: string }> | null
  /** D23 任务书一等事件（五项；未成案为 null）。 */
  brief?: { goal: string; background: string; acceptance: string; nonGoals: string; deliverables: string } | null
  /** D24 签发定稿（五项；未签发为 null）——签发后它是发布的唯一依据，原稿 brief 保留。 */
  briefSigned?: { goal: string; background: string; acceptance: string; nonGoals: string; deliverables: string } | null
  /** D24 待签态（投影派生）：L1 呈批件来自任务书且 plan pending——会议室渲染可编辑五项卡。 */
  awaitingSign?: boolean | null
  /** D27 下令来源（旧命令 null=舰长亲手语义；proxy-…=代理舰长席拟令——卡面徽标）。 */
  issuedBy?: string | null
  /** D39 事件源进水口：外部来源审计（Mandate-lite；null=舰长亲手）。 */
  origin?: { source: string; kind: string; url: string | null; author: string | null; threadKey: string | null; strength: 'explicit' | 'inferred'; observedAt: string } | null
  /** D39-C 订阅扇出：外部源线程后续进件（context-only；null=无进件）。 */
  inputs?: Array<{ ts: string; text: string; author: string | null; url: string | null }> | null
}

export interface BoardTask {
  taskId: string
  title: string
  status: 'draft' | 'published' | 'in_progress' | 'reported' | 'failed' | 'closed'
  priority: 'normal' | 'high'
  quality: BoardQuality
  rounds: number
  attempts: number
  deps: string[]
  lastError: string | null
  workspacePath: string | null
  /** V15：工作区绑定形态投影（null=旧任务，客户端回落路径启发式）。 */
  workspaceKind: string | null
  claimedBy: string | null
  /** V24.1 席别徽标（task_conscripted 上账；null=老任务/未征召；可选=旧投影兼容）。 */
  executorSeat?: string | null
  startedAt: string
  brief: string
  acceptance: string
  schedule: { cron: string; enabled: boolean; nextRunAt: string | null } | null
  /** V7-⑤ 只读加料：征召排队位次（0=现在可征召；缺失视为未知不提示）。 */
  queueAhead?: number | null
  /** V7-⑤ 只读加料：配额暂停位（in_progress 原地暂停，恢复续作）。 */
  quotaPaused?: boolean
  /** Session cards, newest attempt last. */
  attemptLog: BoardAttempt[]
  troops: BoardTroop[]
  deliverables: BoardDeliverable[]
  reports: BoardReport[]
  comments: BoardComment[]
  closedVerdict: string | null
  /** D39-B Watchdog 哨兵旗（null=无）：当前 attempt 疑似卡住——卡面徽标数据源。 */
  watchdog?: { flaggedAt: string; reason: string } | null
}

/** One externally-attached thread (v3 挂载 — the battlefield's「外部」cards). */
export interface BoardThread {
  sessionId: string
  note: string
  attachedAt: string
}

export interface BoardData {
  ok: boolean
  active: boolean
  warRoot: string
  hqSessionId: string | null
  revision?: string
  /** D26 舰桥频道面（旗 ON 时服务端才带）：客户端据此决定默认脸面=聊天窗。
   *  D27：proxy=代理舰长席在役（false=聊天降级态）；verdictAuthorized=舰长已
   *  授权代定夺（授权钮的数据面）。 */
  bridge?: { enabled: boolean; proxy?: boolean; verdictAuthorized?: boolean }
  commands: BoardCommand[]
  tasks: BoardTask[]
  threads: BoardThread[]
  /** V18 注册星球（真实工作区；HQ 弹窗/发布侧注册，planets.jsonl 折叠）。 */
  planets?: ReadonlyArray<{ path: string; title: string | null; registeredAt: string }>
  roster: Array<{ name: string; label: string; description: string; sandboxMode: string; source: string }>
  rosterErrors: string[]
}

/** V18.8 起草器「星球→战线」融合选择器选项（views 派生）。 */
export interface FrontChoice {
  /** 战线锚命令（本地Ⅰ代）——键与聚焦路由同源。 */
  readonly rootCommandId: string
  /** 段内最新令（continuesFrom 落点）。 */
  readonly contId: string
  /** 战线绑定的星球键（未锚定战线不入选项）。 */
  readonly bf: string
  readonly label: string
  readonly live: boolean
  readonly gens: number
  readonly hueSlot: number
  /** 段内全部命令 id——下续战令播种可能指到段中代，选中高亮要认得出。 */
  readonly members: ReadonlyArray<string>
}

/** 命令区 + 按钮 → 建一张 draft 命令卡（命令引信 15s 内转交大副）。 */
export async function createCommand(text: string, cron?: string, continuesFrom?: string, name?: string): Promise<{ ok: boolean; commandId?: string; scheduled?: boolean; continuationMode?: 'deepen' | 'retry' | 'pivot'; error?: string }> {
  try {
    const payload: Record<string, string> = { text }
    if (cron !== undefined) payload.cron = cron
    if (continuesFrom !== undefined) payload.continuesFrom = continuesFrom
    if (name !== undefined && name.trim() !== '') payload.name = name.trim().slice(0, 24)
    const res = await fetch('/warroom/api/commands', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const body = await res.json() as { ok: boolean; commandId?: string; scheduled?: boolean; continuationMode?: 'deepen' | 'retry' | 'pivot'; error?: string }
    return body
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** 进入大副会话时把 received 命令卡翻成 对话中。 */
export async function markTalking(commandId: string): Promise<void> {
  try {
    await fetch('/warroom/api/commands/talking', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ commandId }),
    })
  } catch {
    // Best-effort transition — the card still opens the session.
  }
}

/** V5 档位账本：舰长在命令卡上升降档（未分诊/旗关时服务端拒绝）。 */
export async function regradeCommand(commandId: string, grade: 'L0' | 'L1' | 'L2'): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/warroom/api/commands/regrade', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ commandId, grade }),
    })
    const body = await res.json() as { ok: boolean; error?: string }
    return body
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** V5-R3 计划判定：舰长批准/驳回待批计划。 */
/** V17 归档：链全终局的命令批量归档全部相关会话（服务端同闸；不可逆）。 */
export async function archiveCommand(commandId: string): Promise<{ ok: boolean; archived?: number; failed?: Array<{ sessionId: string; code: string; message: string }>; error?: string }> {
  try {
    const r = await fetch('/warroom/api/archive', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ commandId }),
    })
    return (await r.json()) as { ok: boolean; archived?: number; failed?: Array<{ sessionId: string; code: string; message: string }>; error?: string }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** D24：brief 五项（签发时可携舰长修改后的定稿文本）。 */
export interface BriefFive {
  goal: string
  background: string
  acceptance: string
  nonGoals: string
  deliverables: string
}

export async function decidePlan(commandId: string, decision: 'approve' | 'reject', note?: string, brief?: BriefFive): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/warroom/api/commands/plan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ commandId, decision, ...(note !== undefined ? { note } : {}), ...(brief !== undefined ? { brief } : {}) }),
    })
    const body = await res.json() as { ok: boolean; error?: string }
    return body
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** 舰长一键验收（独立形态收官路径，2026-09-02 按钮接线轮）：直达
 * war_close_task（与批计划同级的舰长决策——板面决策钮，非自由输入）。
 * 复用 /warroom/api/tools/call（agentId=captain-board，账本可溯）。 */
export async function closeTask(taskId: string, verdict: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/warroom/api/tools/call', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'war_close_task', arguments: { task_id: taskId, verdict }, agentId: 'captain-board' }),
    })
    const body = await res.json() as { ok?: boolean; error?: string }
    if (body.ok === true) return { ok: true }
    return { ok: false, error: body.error ?? activeCopy().attach.unknown }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** P0-1 板内答复（2026-09-02 脱离宿主九件）：talking 命令的舰长答复 →
 *  POST /commands/answer → daemon 经 pi RPC 续跑送进大副会话（受理即回）。
 *  D26：channel 入参（'board'|'bridge'，缺省 board）——审计可分对话面来源。 */
export async function answerCommand(commandId: string, text: string, channel: 'board' | 'bridge' = 'board'): Promise<{ ok: boolean; note?: string; error?: string }> {
  try {
    const res = await fetch('/warroom/api/commands/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ commandId, text, channel }),
    })
    return await res.json() as { ok: boolean; note?: string; error?: string }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** D26 舰桥频道消息（/bridge/messages 的渲染面形状——与服务端 BridgeMessage 同构）。 */
export interface BridgeChatMessage {
  kind: 'user' | 'agent' | 'system'
  ts: string
  text: string
  /** 舰长撤回标记（append-only 墓碑 fold——板上显「已撤回」）。 */
  recalled?: boolean
  commandRefs?: string[]
  noticeKind?: 'reported' | 'clarify' | 'retry' | 'terminal' | 'scheduled' | 'scene' | 'intake' | 'watchdog'
  refs?: Record<string, string>
  /** D28 图景附件：沙箱 iframe 渲染的已对账图页（GET /warroom/api/artifact/<id>）。 */
  artifact?: { id: string; title: string }
  /** D37 回合计量（内置 loop 终答随账——消息 meta 行数据源）。 */
  meta?: { model: string; effort: string; elapsedMs: number; promptTokens?: number; completionTokens?: number }
}

/** D37 loop 运行视图（GET loop-config 回读：思考档+占用表+最近轮计量）。 */
export interface LoopView {
  model: string
  baseUrl: string
  effort: '' | 'fast' | 'deep'
  effortSupported?: boolean
  keySource: 'none' | 'config' | 'env'
  contextEstimate?: { total: number; teaching: number; history: number; ledger: number; pending: number; contextWindow: number | null }
  lastUsage?: { model: string; effort: string; elapsedMs: number; usage?: { promptTokens?: number; completionTokens?: number; reasoningTokens?: number } }
}

/** D37 拉取 loop 运行视图（daemon 不在=诚实 null——UI 面板隐藏）。 */
export async function fetchLoopView(): Promise<LoopView | null> {
  try {
    const res = await fetch('/warroom/api/loop-config')
    if (!res.ok) return null
    const d = await res.json() as { ok?: boolean } & LoopView
    return d.ok === true ? d : null
  } catch { return null }
}

/** D39 事件源视图（GET /sources：源配置/健康/统计+最近处置）。 */
export interface SourcesView {
  sources: Array<{
    id: string
    kind: string
    enabled: boolean
    configured?: boolean
    repo?: string
    tokenPresent?: boolean
    admission: 'off' | 'observe' | 'auto'
    allow: string[]
    writeback?: boolean
    pollSec?: number
    cursor?: string | null
    lastPollAt?: string | null
    lastError?: string | null
  }>
  counts: { admitted: number; observed: number; filtered: number; fanned: number }
  recent: Array<{ ts: string; sourceId: string; kind: string; author: string; excerpt: string; disposition: string; url?: string; directiveId?: string }>
}

/** D39 拉取事件源视图（旗 OFF/daemon 缺席/形状不对=诚实 null——设置段隐藏）。 */
export async function fetchSourcesView(): Promise<SourcesView | null> {
  try {
    const res = await fetch('/warroom/api/sources')
    if (!res.ok) return null
    const d = await res.json() as { ok?: boolean } & Partial<SourcesView>
    return d.ok === true && Array.isArray(d.sources) && d.counts !== undefined && Array.isArray(d.recent) ? d as SourcesView : null
  } catch { return null }
}

/** D39 保存事件源配置（POST /sources 局部补丁——token 留空=保持不变）。 */
export async function saveSourcesPatch(patch: { github?: Partial<{ enabled: boolean; repo: string; token: string; allow: string[]; admission: 'off' | 'observe' | 'auto'; writeback: boolean }>; ingest?: Partial<{ allow: string[]; admission: 'off' | 'observe' | 'auto' }> }): Promise<{ ok: boolean; error?: string; view?: SourcesView }> {
  try {
    const res = await fetch('/warroom/api/sources', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    })
    const d = await res.json() as { ok?: boolean; error?: string } & Partial<SourcesView>
    const viewOk = d.ok === true && Array.isArray(d.sources) && d.counts !== undefined && Array.isArray(d.recent)
    return { ok: viewOk, ...(viewOk ? { view: d as SourcesView } : {}), ...(!viewOk && d.error !== undefined ? { error: d.error } : {}) }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** D37 保存思考强度档位（POST loop-config 局部补丁——即时生效）。 */
export async function saveLoopEffort(effort: '' | 'fast' | 'deep'): Promise<boolean> {
  try {
    const res = await fetch('/warroom/api/loop-config', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ effort }),
    })
    const d = await res.json() as { saved?: { ok?: boolean } }
    return d.saved?.ok === true
  } catch { return false }
}

/** D37 停止在途 loop 轮（丢弃在途不降级）。回执=是否确有在途轮被停。 */
export async function abortLoop(): Promise<boolean> {
  try {
    const res = await fetch('/warroom/api/loop-abort', { method: 'POST' })
    if (!res.ok) return false
    const d = await res.json() as { stopped?: boolean }
    return d.stopped === true
  } catch { return false }
}

/** D26 舰长发话入账（写通道本体：追加即受理，大副 15s tick 回话）。 */
export async function sendBridgeMessage(text: string): Promise<{ ok: boolean; ts?: string; error?: string }> {
  try {
    const res = await fetch('/warroom/api/bridge/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    })
    return await res.json() as { ok: boolean; ts?: string; error?: string }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** D38.3 舰长撤回自己的话轮（append-only 墓碑：板上显「已撤回」，账本留审计）。 */
export async function recallBridgeMessage(ts: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/warroom/api/bridge/recall', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ts }),
    })
    return await res.json() as { ok: boolean; error?: string }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** D27 定夺授权开关（舰长显式动作）：运行态翻转代理舰长代定夺——不落盘，
 *  重启回落未授权。回执 note 由板面直显。 */
export async function setBridgeProxyVerdict(granted: boolean): Promise<{ ok: boolean; verdictAuthorized?: boolean; note?: string; error?: string }> {
  try {
    const res = await fetch('/warroom/api/bridge/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proxyVerdict: granted }),
    })
    return await res.json() as { ok: boolean; verdictAuthorized?: boolean; note?: string; error?: string }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** P0-3 撤令（2026-09-02 脱离宿主九件）：captain-board 通道打 war_abandon_command
 *  （收官钮同构）。已批准出任务的命令会被工具诚实拒绝——错误文案原样上抛板面。 */
export async function abandonCommand(commandId: string, reason: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/warroom/api/tools/call', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'war_abandon_command', arguments: { command_id: commandId, reason }, agentId: 'captain-board' }),
    })
    const body = await res.json() as { ok?: boolean; error?: string }
    if (body.ok === true) return { ok: true }
    return { ok: false, error: body.error ?? activeCopy().attach.unknown }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** v3 挂载: pin an external session onto the battlefield. */
export async function attachThread(sessionId: string, note: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/warroom/api/threads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, note }),
    })
    const body = await res.json() as { ok: boolean; error?: string }
    return body
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** v3 摘除: unpin an externally-attached session from the battlefield. */
export async function detachThread(sessionId: string): Promise<void> {
  try {
    await fetch('/warroom/api/threads/detach', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    })
  } catch {
    // Best-effort — the next board refresh reconciles.
  }
}

/** 事件流不可用时的兜底轮询节奏（正常路径：SSE 推送驱动即时刷新）。 */
const SAFETY_POLL_MS = 15_000

class WarBoardStore {
  private snapshot: BoardData | null = null
  private error: string | null = null
  private timer: ReturnType<typeof setInterval> | undefined
  private source: EventSource | undefined
  private lastRev: string | undefined
  private readonly listeners = new Set<() => void>()

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1) {
      void this.tick()
      this.openStream()
      this.timer = setInterval(() => { void this.tick() }, SAFETY_POLL_MS)
    }
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) {
        if (this.timer !== undefined) {
          clearInterval(this.timer)
          this.timer = undefined
        }
        this.closeStream()
      }
    }
  }

  getSnapshot = (): BoardData | null => this.snapshot
  getError = (): string | null => this.error

  refresh = (): void => { void this.tick() }

  private openStream(): void {
    if (typeof EventSource === 'undefined') return
    try {
      const es = new EventSource('/warroom/api/events')
      es.onmessage = (ev: MessageEvent<string>) => {
        try {
          const rev = (JSON.parse(ev.data) as { rev?: string }).rev
          if (rev !== undefined && rev !== this.lastRev) {
            this.lastRev = rev
            void this.tick()
          }
        } catch {
          // Malformed frame — the safety poll covers us.
        }
      }
      this.source = es
    } catch {
      // EventSource refused — safety poll stays.
    }
  }

  private closeStream(): void {
    this.source?.close()
    this.source = undefined
    this.lastRev = undefined
  }

  private tickInFlight = false
  private tickQueued = false
  private async tick(): Promise<void> {
    // 单飞+合并（2026-12 性能刀）：SSE rev 帧/安全轮询/动作后 refresh 三源同窗
    // 并发触发时，旧实现放任并发 fetch 且慢的旧响应可能后到覆写新板（乱序回写
    // ——revision 只驱动拉取不校验写回）。在途期间的新触发只立 queued 旗，
    // 本轮结束后补跑一轮拿最新。
    if (this.tickInFlight) { this.tickQueued = true; return }
    this.tickInFlight = true
    try {
      do {
        this.tickQueued = false
        try {
          const res = await fetch('/warroom/api/board')
          if (!res.ok) throw new Error(`board HTTP ${res.status}`)
          const data = await res.json() as BoardData
          this.snapshot = data
          if (data.revision !== undefined) this.lastRev = data.revision
          this.error = null
        } catch (err) {
          this.error = err instanceof Error ? err.message : String(err)
        }
      } while (this.tickQueued)
    } finally {
      this.tickInFlight = false
    }
    for (const l of this.listeners) l()
  }
}

export const warBoardStore = new WarBoardStore()

export interface UseWar {
  data: BoardData | null
  error: string | null
  refresh: () => void
}

export function useWar(): UseWar {
  const data = useSyncExternalStore(warBoardStore.subscribe, warBoardStore.getSnapshot, warBoardStore.getSnapshot)
  const error = useSyncExternalStore(warBoardStore.subscribe, warBoardStore.getError, warBoardStore.getError)
  return { data, error, refresh: warBoardStore.refresh }
}
