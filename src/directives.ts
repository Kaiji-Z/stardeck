/**
 * The sovereign's directive feed (命令区) — v2.0. Natural-language commands
 * created from the board UI, relayed to the staff by the host command
 * fuse, and resolved either into a published task (approved) or dropped
 * (cancelled). One append-only JSONL log at `<stateDir>/directives.jsonl`,
 * folded on read — the same discipline as the campaign logs (never
 * overwrite, derive state).
 * @module dsh-plugin-warroom/directives
 */

import { join } from 'node:path'
import { appendJsonl, appendJsonlBatch } from './jsonl.ts'
import { readJsonlCached, foldMemo } from './fold-cache.ts'
import { nextRunOf } from './schedule.ts'
import type { TaskStatus } from './types.ts'

/** Directive lifecycle on the 命令区 board column. */
export type DirectiveStatus = 'draft' | 'received' | 'talking' | 'approved' | 'cancelled'

/** V10 战线续接模式——创建时按父命令当时的战线状态冻结（嫁接是历史不是开关）：
 * deepen=接已终态的成功仗深化、retry=接败仗再战、pivot=插入进行中的执行会话。 */
export type ContinuationMode = 'deepen' | 'retry' | 'pivot'

/** V5 autonomy grade — L0 直发 / L1 计划后做 / L2 澄清收敛后计划（SPEC §1）。
 *  D24 两档制（2026-09-08）：新流程只分 L0（直发）/L1（签任务书）；L2 退役——
 *  类型保留 'L2' 仅为老账本 fold 兼容，分诊正典与改档 UI 不再产出。 */
export type DirectiveGrade = 'L0' | 'L1' | 'L2'

/** Sovereign override markers baked into the command text (SPEC §0 档位覆写):
 *  `!!直接做` forces L0, `??先看方案` forces L1（D24 两档制：先看方案=签任务书
 *  档——舰长要亲自定稿再放行，原 L2 语义由 L1 签发流吸收）——they outrank the
 *  staff's suggestion, host-side enforced (never trust the model to honor them). */
export function overrideMarkerOf(text: string): { grade: DirectiveGrade; marker: '!!' | '??' } | undefined {
  if (text.includes('??先看方案')) return { grade: 'L1', marker: '??' }
  if (text.includes('!!直接做')) return { grade: 'L0', marker: '!!' }
  return undefined
}

/** D39 事件源进水口：命令卡的外部来源（Mandate-lite——不可变授权审计，随
 *  created 事件冻结）。strength=准入门判定（explicit=允许名单内的显式请求；
 *  inferred=observe/auto 档放行的推断候选）。threadKey=源线程键（如
 *  `github:owner/repo#12`）——订阅扇出（D39-C）的关联锚。旧日志无此字段=
 *  human 亲手，零迁移。 */
export interface DirectiveOrigin {
  readonly source: 'github' | 'ingest'
  readonly kind: 'issue' | 'pr' | 'comment' | 'manual'
  readonly url?: string
  readonly author?: string
  readonly threadKey?: string
  readonly strength: 'explicit' | 'inferred'
  readonly observedAt: string
}

/** D39-C 订阅扇出：外部源线程上的后续进件（context-only——不改 status、不扩权，
 *  superagent「收上下文≠收授权」红线）。终态守卫前置：approved/cancelled 卡不吃新件。 */
export interface DirectiveInput {
  readonly ts: string
  readonly text: string
  readonly author?: string
  readonly url?: string
  /** 源触发指纹（sourceId::externalId）——扇出幂等的崩溃窗自愈依据：input 已
   *  在场而 seen 缺席（两账本跨文件无单写原子）时凭它认出「已扇出」。 */
  readonly originKey?: string
}

/** 进件环形上限：卡上下文是「最近发生了什么」，不是全文档案——长线程截尾。 */
export const DIRECTIVE_INPUTS_CAP = 20

/** One sovereign command, folded from the directive log. */
export interface Directive {
  readonly id: string
  /** The sovereign's natural-language text, verbatim. */
  readonly text: string
  readonly createdAt: string
  status: DirectiveStatus
  /** The 大副部 session that took the command (set on receive). */
  staffSessionId?: string
  /** The task this directive became (set on approval). */
  taskId?: string
  /** Cancellation reason (set on cancel). */
  cancelledReason?: string
  /** V5 档位账本：当前生效档位（triaged 首落，regraded 可改）。 */
  grade?: DirectiveGrade
  /** 分诊/改档理由（最新一条）。 */
  gradeReason?: string
  /** 分诊置信度（0-1，大副自报；regrade 不改它）。 */
  gradeConfidence?: number
  /** 舰长改档次数（审计）。 */
  regrades?: number
  /** V5-R3 计划态：当前待批/已批/被驳的计划（最新一次呈报）。 */
  plan?: { text: string; status: 'pending' | 'approved' | 'rejected'; decidedAt?: string; /** 驳回理由（舰长意见——重拟工单随行；批准 note 不落此键）。 */ reason?: string }
  /** V6 命令拆解（flag staff-decompose）：大副呈批的结构化拆解（最新一稿）。
   *  plan 卡走既有计划态；本字段是机器可读的子任务书，成链发布时逐个落地。 */
  decomposition?: { plan: string; tasks: Array<{ title: string; brief: string; acceptance: string }> }
  /** V9.2 定时下达：created 带 cron 即待发（dispatchedAt 空时引信不取）；
   *  到点 tick 补 directive_dispatched 后回归常轨（一次性，不循环）。 */
  schedule?: { cron: string; dispatchedAt?: string }
  /** V10 战线链：本命令所续接的父命令号（缺省=初代）。append-only 历史零迁移。 */
  readonly continuesFrom?: string
  /** V10 续接意图（与 continuesFrom 同源冻结；pivot 的实际投递由引信分路）。 */
  readonly continuation?: { readonly mode: ContinuationMode; readonly parentId: string }
  /** V15 战线命名：舰长下达时可选（不填=命令原文当战线名）。 */
  readonly name?: string
  /** D27 下令来源（审计，旧日志缺省='human' 语义）：'human'=舰长亲手（composer/
   *  聚焦页）；'proxy-…'=代理舰长席拟令（聊天对话收割）；其余=外部调用者自报。 */
  readonly issuedBy?: string
  /** 澄清协议态（2026-09-08，最新一轮）：pending=等舰长答复（工单不出单——
   * 「等」就是诚实，也不触发退场罚时）；answered=答复已入账（成案单随行）。
   * round 由 fold 推导（重放稳定）；成案动作（triaged/plan_opened/decomposed）
   * 清账——对话化为行动后澄清态失去意义。options=逐问选择题选项（开放问
   * []，旧日志缺省——渲染层按开放问处理）。 */
  clarification?: { questions: string[]; options?: string[][]; round: number; status: 'pending' | 'answered'; requestedAt: string; answeredAt?: string; answer?: string }
  /** 会议室时间轴（D23 第四刀 2026-09-08，纯读投影派生）：每轮问答一条——
   * requested 追加、answered 回填答复；成案动作只清 clarification 活动态，
   * 历史轮次保留（「聊到哪了」的全史在场可见）。旧日志零迁移（缺席=未定义）。 */
  clarificationRounds?: Array<{ round: number; questions: string[]; options?: string[][]; requestedAt: string; answeredAt?: string; answer?: string }>
  /** 任务书一等账本事件（五项，后写覆盖）：大副成案的谈判产物——先于计划
   * 存在、独立于发布审计在案（计划稿/发布只留结果，任务书留下「怎么谈拢的」）。 */
  brief?: { goal: string; background: string; acceptance: string; nonGoals: string; deliverables: string; ts: string }
  /** D24 签发任务书（2026-09-08）：舰长对 L1 呈批件的定稿文本（可逐项修改）
   * ——发布的唯一依据；brief 原稿保留不覆盖（谈/签两笔审计链）。 */
  briefSigned?: { goal: string; background: string; acceptance: string; nonGoals: string; deliverables: string; ts: string; note?: string }
  /** V17 归档（舰长手动，仅链全终局可入）：宿主会话已 archiveSession 的账面痕迹。
   *  不改 status——archived 叠在终局之上的第二维度；会话清单随事件冻结。 */
  archived?: { at: string; sessions: string[] }
  /** D39 事件源进水口：卡的外部来源审计（随 created 冻结，Mandate-lite）。 */
  readonly origin?: Readonly<DirectiveOrigin>
  /** D39-C 订阅扇出：外部源线程后续进件（环形 ≤{@link DIRECTIVE_INPUTS_CAP}，
   *  context-only 不改状态）。 */
  inputs?: Array<DirectiveInput>
}

/** The directive log's entry union (one JSON line each). */
export type DirectiveEvent =
  | { type: 'directive_created'; ts: string; directiveId: string; text: string; cron?: string;
      /** V10 战线续接：可选嫁接指针 + 冻结模式（旧日志无此字段照常 fold=初代）。 */
      continuesFrom?: string; continuationMode?: ContinuationMode; /** V15 战线命名（可选，不填=命令原文当战线名）。 */ name?: string; /** D27 下令来源（缺省=human 语义）。 */ issuedBy?: string; /** D39 事件源进水口：外部来源审计（缺省=human 亲手）。 */ origin?: DirectiveOrigin }
  | { type: 'directive_dispatched'; ts: string; directiveId: string }
  | { type: 'directive_session_opened'; ts: string; directiveId: string; staffSessionId: string }
  | { type: 'directive_received'; ts: string; directiveId: string; staffSessionId: string }
  | { type: 'directive_talking'; ts: string; directiveId: string }
  | { type: 'directive_triaged'; ts: string; directiveId: string; grade: DirectiveGrade; reason: string; confidence?: number; suggested?: DirectiveGrade; override?: '!!' | '??' }
  | { type: 'directive_regraded'; ts: string; directiveId: string; grade: DirectiveGrade; reason: string }
  // V5-R3 计划态（插件自建——R1 定案：宿主 plan-mode 宿主面不可达）：
  // opened 落计划草案（重复呈报即覆盖待批稿）；approved/rejected 是舰长
  // 判定（decision 路由落地）。发布硬门只认 approved。
  | { type: 'directive_plan_opened'; ts: string; directiveId: string; plan: string }
  | { type: 'directive_plan_approved'; ts: string; directiveId: string; note?: string }
  | { type: 'directive_plan_rejected'; ts: string; directiveId: string; reason: string }
  // V6 命令拆解（flag staff-decompose）：结构化拆解随计划稿一并呈批——
  // plan 态走既有事件，decomposed 只存机器可读子任务书（成链发布用）。
  | { type: 'directive_decomposed'; ts: string; directiveId: string; plan: string; tasks: Array<{ title: string; brief: string; acceptance: string }> }
  // V5-R3 goal 代管入账：大副状态机 goal（永远 disarm）开/收的审计痕迹。
  | { type: 'directive_goal_opened'; ts: string; directiveId: string; goalId: string; disarmed: boolean }
  | { type: 'directive_goal_settled'; ts: string; directiveId: string; goalId: string }
  | { type: 'directive_approved'; ts: string; directiveId: string; taskId: string }
  | { type: 'directive_cancelled'; ts: string; directiveId: string; reason: string }
  // P0-1 板内答复审计（2026-09-02）：舰长经 pi RPC 续跑把答复送进大副会话——
  // 只入账不改 fold 状态（talking 态由大副后续 war_plan/war_publish 推进）。
  | { type: 'directive_answered'; ts: string; directiveId: string; text: string; channel: string; /** D27：续跑投递通道（pi-rpc/opencode-run）——与 channel（board/bridge 来源）正交，旧日志曾以 via 值覆盖 channel（审计分叉已修）。 */ via?: string }
  // 澄清协议（2026-09-08）：大副收令评估输入成熟度，缺关键项→结构化提问
  // 入账挂起（daemon 从大副最终答复收割）；舰长经答复通道入账→下一轮大副
  // 带问答史成案出任务书。round 不随事件走——fold 推导（重放稳定）。
  // V21.4 选择题式：questions=原始行（含选项标记），options=逐问拆出的选项
  // （开放问为 []，旧日志缺省）——展示层据此渲染选项组。
  | { type: 'directive_clarification_requested'; ts: string; directiveId: string; questions: string[]; options?: string[][] }
  | { type: 'directive_clarification_answered'; ts: string; directiveId: string; text: string; channel: string }
  // 任务书一等事件：五项齐（目标/背景与约束/验收标准/非目标/交付物），
  // 后写覆盖；与 directive_answered 同纪律——审计在案，成案由大副工具动作推进。
  | { type: 'directive_brief_ready'; ts: string; directiveId: string; goal: string; background: string; acceptance: string; nonGoals: string; deliverables: string }
  // D24 两档制（2026-09-08）：L1 签发——舰长对呈批任务书（可逐项修改后）的
  // 签发入账。brief_ready 原稿保留不覆盖（谈的是什么/签的是什么两笔都在），
  // 签发文本是发布的唯一依据（发布工单随行）。note=签发附言（可缺省）。
  | { type: 'directive_brief_signed'; ts: string; directiveId: string; goal: string; background: string; acceptance: string; nonGoals: string; deliverables: string; note?: string }
  // V17 归档：链全终局后舰长手动入档——宿主会话批量 archiveSession 后的账面
  // 落痕（sessions=实际归档成功的清单；部分失败如实缺席，不假装全成）。
  | { type: 'directive_archived'; ts: string; directiveId: string; sessions: string[] }
  // D39-C 订阅扇出：外部源线程的后续进件（context-only——不改 status、不扩权；
  // daemon 收口侧前置过滤终态卡，fold 终态守卫再兜一道）。author/url=源侧身份
  // 与反链（聚焦页「外部进件」段数据源）。
  | { type: 'directive_input'; ts: string; directiveId: string; text: string; author?: string; url?: string; originKey?: string }

/** Terminal statuses — later transitions are ignored (a published command
 * cannot be re-approved, a cancelled one cannot resurrect). */
const TERMINAL: ReadonlySet<DirectiveStatus> = new Set(['approved', 'cancelled'])

function directivesFile(stateDir: string): string {
  return join(stateDir, 'directives.jsonl')
}

/** Append one event as a JSON line to the shared directive log.
 * 对抗审查 2026-09-23（插件仓回流）：经 appendJsonl（尾部半行先治愈再追加
 * ——崩断粘连不再吞事件）。 */
export function appendDirectiveEvent(stateDir: string, event: DirectiveEvent): void {
  appendJsonl(directivesFile(stateDir), event)
}

/** 批量追加（一次 write，插件仓回流）：调用点需要「多枚事件要么一起可见、
 * 要么一起不可见」的写级原子性。顺序即落账顺序。 */
export function appendDirectiveEventBatch(stateDir: string, events: ReadonlyArray<DirectiveEvent>): void {
  appendJsonlBatch(directivesFile(stateDir), events)
}

/** Read and parse the directive log; malformed lines are skipped, not fatal.
 * B1-件③：经 mtime+size 指纹缓存（未变更零重读；append 必失效）。 */
export function readDirectiveEvents(stateDir: string): DirectiveEvent[] {
  return readJsonlCached(directivesFile(stateDir), line => JSON.parse(line) as DirectiveEvent)
}

/**
 * Fold the shared log into directives. Creation order is preserved; events
 * for unknown ids are ignored; transitions after a terminal status are
 * ignored. Pure: no filesystem, no clock.
 */
export function foldDirectives(events: ReadonlyArray<DirectiveEvent>): Directive[] {
  const byId = new Map<string, Directive>()
  for (const event of events) {
    const current = byId.get(event.directiveId)
    if (current === undefined) {
      if (event.type !== 'directive_created') continue
      byId.set(event.directiveId, {
        id: event.directiveId, text: event.text, createdAt: event.ts, status: 'draft',
        ...(event.cron !== undefined ? { schedule: { cron: event.cron } } : {}),
        ...(event.name !== undefined ? { name: event.name } : {}),
        ...(event.issuedBy !== undefined ? { issuedBy: event.issuedBy } : {}),
        ...(event.origin !== undefined ? { origin: event.origin } : {}),
        ...(event.continuesFrom !== undefined
          ? {
              continuesFrom: event.continuesFrom,
              ...(event.continuationMode !== undefined
                ? { continuation: { mode: event.continuationMode, parentId: event.continuesFrom } }
                : {}),
            }
          : {}),
      })
      continue
    }
    // V17 归档在终态守卫**之前**处理——archived 叠在 approved/cancelled 之上，
    // 是唯一允许在终态后改账的事件（终态本身仍不可复活）。
    if (event.type === 'directive_archived') {
      current.archived = { at: event.ts, sessions: event.sessions }
      continue
    }
    // D23 任务书同理：它是「怎么谈拢的」审计产物，退场收割必然落在发布
    // （approved）之后——不叠在终态之上就永远进不了账（V20.2 实弹抓的正是这个）。
    if (event.type === 'directive_brief_ready') {
      current.brief = { goal: event.goal, background: event.background, acceptance: event.acceptance, nonGoals: event.nonGoals, deliverables: event.deliverables, ts: event.ts }
      continue
    }
    // D24 签发任务书：舰长定稿文本单独入账，brief 原稿保留（谈/签两笔审计链）。
    // 签发只发生在发布前（talking 期），但同一终态前放行纪律与 brief_ready 对齐——
    // 收割/签发的时序竞态不丢账。
    if (event.type === 'directive_brief_signed') {
      current.briefSigned = { goal: event.goal, background: event.background, acceptance: event.acceptance, nonGoals: event.nonGoals, deliverables: event.deliverables, ts: event.ts, ...(event.note !== undefined ? { note: event.note } : {}) }
      continue
    }
    if (TERMINAL.has(current.status)) continue
    // 术语归一（secretary→staff）的账本兼容：V5 前的旧日志字段是
    // secretarySessionId——fold 双读归一，append-only 历史不必迁移。
    const sessionOf = (e: DirectiveEvent): string | undefined =>
      (e as { staffSessionId?: unknown }).staffSessionId !== undefined
        ? (e as { staffSessionId: string }).staffSessionId
        : (e as { secretarySessionId?: string }).secretarySessionId
    switch (event.type) {
      // v3 每命令一会话: the per-command staff session lands BEFORE the relay
      // text goes out, so a failed prompt retries into the same conversation.
      case 'directive_session_opened':
        current.staffSessionId = sessionOf(event)
        break
      case 'directive_received':
        current.status = 'received'
        current.staffSessionId = sessionOf(event)
        break
      case 'directive_talking':
        current.status = 'talking'
        break
      // V5 档位账本：triaged 首落档位（含 override 强制改档痕迹），regraded
      // 舰长升降档（计数审计）。二者均受终态守卫——approved/cancelled 后档位失去意义。
      case 'directive_triaged':
        current.grade = event.grade
        current.gradeReason = event.reason
        if (event.confidence !== undefined) current.gradeConfidence = event.confidence
        if (current.clarification?.status === 'answered') delete current.clarification
        break
      case 'directive_regraded':
        current.grade = event.grade
        current.gradeReason = event.reason
        current.regrades = (current.regrades ?? 0) + 1
        break
      // 澄清协议：requested 挂起（round 由 fold 推导——重放稳定；draft/received
      // 一并翻 talking——挂起即「在大副对话里成形」）；answered 只翻 pending 态
      // （对无挂起命令的答复是重放/撕账——忽略不动）；成案动作清账（对话化为
      // 行动后澄清态失去意义，常规 plan/publish 路由接管）。
      case 'directive_clarification_requested': {
        const round = (current.clarification?.round ?? 0) + 1
        current.clarification = {
          questions: event.questions,
          ...(event.options !== undefined ? { options: event.options } : {}),
          round,
          status: 'pending',
          requestedAt: event.ts,
        }
        current.clarificationRounds = [
          ...(current.clarificationRounds ?? []),
          { round, questions: event.questions, ...(event.options !== undefined ? { options: event.options } : {}), requestedAt: event.ts },
        ]
        if (current.status === 'draft' || current.status === 'received') current.status = 'talking'
        break
      }
      case 'directive_clarification_answered':
        if (current.clarification !== undefined && current.clarification.status === 'pending') {
          current.clarification = { ...current.clarification, status: 'answered', answer: event.text, answeredAt: event.ts }
          const rounds = [...(current.clarificationRounds ?? [])]
          const last = rounds[rounds.length - 1]
          if (last !== undefined && last.round === current.clarification.round) {
            rounds[rounds.length - 1] = { ...last, answer: event.text, answeredAt: event.ts }
            current.clarificationRounds = rounds
          }
        }
        break
      // V5-R3 计划态：opened 覆盖待批稿；判定只在 pending 时生效（幂等——
      // 路由层已挡重放，fold 层再兜一道）。驳回后大副重呈新稿即回 pending
      // （多轮收敛的机械表达）。终态守卫沿用。
      case 'directive_plan_opened':
        current.plan = { text: event.plan, status: 'pending' }
        if (current.clarification?.status === 'answered') delete current.clarification
        break
      // V6 拆解：重复呈报覆盖（与 plan_opened 同语义）；终态守卫沿用。
      case 'directive_decomposed':
        current.decomposition = { plan: event.plan, tasks: event.tasks }
        if (current.clarification?.status === 'answered') delete current.clarification
        break
      case 'directive_plan_approved':
        if (current.plan !== undefined && current.plan.status === 'pending') {
          current.plan.status = 'approved'
          current.plan.decidedAt = event.ts
        }
        break
      case 'directive_plan_rejected':
        if (current.plan !== undefined && current.plan.status === 'pending') {
          current.plan.status = 'rejected'
          current.plan.decidedAt = event.ts
          current.plan.reason = event.reason
        }
        break
      case 'directive_approved':
        current.status = 'approved'
        current.taskId = event.taskId
        break
      case 'directive_cancelled':
        current.status = 'cancelled'
        current.cancelledReason = event.reason
        break
      // V9.2 定时下达到点：一次性发令（幂等——已发过的不再改）。发完保持
      // draft，命令引信下一 tick（≤15s）照常把它转达大副。
      case 'directive_dispatched':
        if (current.schedule !== undefined && current.schedule.dispatchedAt === undefined) {
          current.schedule.dispatchedAt = event.ts
        }
        break
      // D39-C 订阅扇出：外部源线程后续进件——context-only（不改 status、不
      // 扩权），环形截尾保最近 {@link DIRECTIVE_INPUTS_CAP} 条；终态卡不吃
      // 新件（收口侧已过滤，这里是第二道守卫——重放/乱序防御）。
      case 'directive_input': {
        const inputs = [...(current.inputs ?? []), { ts: event.ts, text: event.text, ...(event.author !== undefined ? { author: event.author } : {}), ...(event.url !== undefined ? { url: event.url } : {}), ...(event.originKey !== undefined ? { originKey: event.originKey } : {}) }]
        current.inputs = inputs.length > DIRECTIVE_INPUTS_CAP ? inputs.slice(inputs.length - DIRECTIVE_INPUTS_CAP) : inputs
        break
      }
    }
  }
  return [...byId.values()]
}

/** V10 战线链索引（纯，双端复用）：对已折出的命令集做一次祖先闭包遍历。
 *  服务端下达路由只允许 continuesFrom 指向账本中已存在的命令，正常数据天然
 *  无环；本函数仍带深度上限与环/悬挂防御——手改日志最多得到「各自成段」的
 *  稳定投影，绝不抛错、绝不死循环。 */
export interface ChainFold {
  /** 命令 → 链根 id。 */
  readonly rootByCommand: ReadonlyMap<string, string>
  /** 命令 → 代际（初代=1，无徽标；Ⅱ 起上徽标）。 */
  readonly generationOf: ReadonlyMap<string, number>
  /** 链根 → 全体成员 id（按代序Ⅰ→…）。 */
  readonly membersOfRoot: ReadonlyMap<string, readonly string[]>
}

/** 手改日志的环/超深防御上限——真实战线到达不了这个代数。 */
const CHAIN_DEPTH_CAP = 32

export function foldChains(dirs: ReadonlyArray<Directive>): ChainFold {
  const byId = new Map(dirs.map(d => [d.id, d]))
  const rootByCommand = new Map<string, string>()
  const generationOf = new Map<string, number>()
  const membersOfRoot = new Map<string, string[]>()
  for (const d of dirs) {
    if (generationOf.has(d.id)) continue
    const path: Directive[] = []
    const seen = new Set<string>()
    let cur: Directive = d
    let truncated = false
    while (true) {
      if (seen.has(cur.id) || path.length >= CHAIN_DEPTH_CAP) { truncated = true; break }
      seen.add(cur.id)
      path.push(cur)
      if (cur.continuesFrom === undefined) break // 真初代：path 尾即链根
      const parent = byId.get(cur.continuesFrom)
      if (parent === undefined) break // 悬挂指针：上一站按段根投影（半截导入兼容）
      cur = parent
    }
    if (truncated) {
      // 环或超深（只剩手改日志会出现）：该命令自封一段，不连祖先——稳定、诚实。
      rootByCommand.set(d.id, d.id)
      generationOf.set(d.id, 1)
      membersOfRoot.set(d.id, [d.id])
      continue
    }
    const root = path[path.length - 1]!
    for (let i = path.length - 1; i >= 0; i--) {
      const node = path[i]!
      if (generationOf.has(node.id)) continue
      const gen = path.length - i
      generationOf.set(node.id, gen)
      rootByCommand.set(node.id, root.id)
      const list = membersOfRoot.get(root.id) ?? []
      list.push(node.id)
      membersOfRoot.set(root.id, list)
    }
  }
  return { rootByCommand, generationOf, membersOfRoot }
}

/** 链色槽位：FNV-1a 变体——同根同槽跨重启稳定；服务端算好喂给客户端，
 *  前端不复算哈希（单一事实源）。 */
export function chainHueSlot(rootId: string, slots = 8): number {
  let h = 2166136261
  for (let i = 0; i < rootId.length; i++) {
    h ^= rootId.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) % slots
}

/** 续接模式推导输入：父命令的挂链任务执行切片（由调用方从 campaign 投影裁出）。 */
export interface ContinuationTaskFace {
  status: TaskStatus
  /** 尝试日志里最近一个已有结算态的结果。 */
  lastOutcome?: 'failed' | 'reported' | 'succeeded'
  /** 未结束 attempt 的外勤小队会话号（进行中才有）。 */
  liveAttemptSessionId?: string
}

/**
 * 按父命令当时的状态推导续接模式（纯）——下达路由的冻结依据：
 * 大副对话未成形→拒绝（直接继续谈）；执行中→pivot（需活体 attempt 会话）；
 * 成功收官/closed→deepen；失败→retry。错误给可直接展示给舰长的理由。
 */
export function deriveContinuation(
  parent: { status: DirectiveStatus; taskId?: string },
  task?: ContinuationTaskFace,
): { mode: ContinuationMode; targetSessionId?: string } | { error: string } {
  if (parent.status === 'cancelled') return { error: '被取消的命令没有可续接的战线——请直接下新命令。' }
  if (parent.status !== 'approved') return { error: '这条命令还在大副对话里成形，直接点进命令卡继续谈即可；可续接的是已发布成形的任务。' }
  if (parent.taskId === undefined || task === undefined) return { error: '命令已批准但任务尚未发布成形，暂无可续接的任务。' }
  if (task.lastOutcome === 'failed' || task.status === 'failed') return { mode: 'retry' }
  if (task.status === 'closed' || task.lastOutcome === 'succeeded' || task.lastOutcome === 'reported') return { mode: 'deepen' }
  if (task.liveAttemptSessionId !== undefined) return { mode: 'pivot', targetSessionId: task.liveAttemptSessionId }
  return { error: '执行正在排队（外勤小队尚未领令开工），此刻无可转向的执行会话。' }
}

/** Load all directives from disk (read + fold), oldest first.
 * 2026-12 性能刀：fold 结果按冻结事件数组身份跨调用记忆（foldMemo）——
 * readJsonlCached 未变更时返回同一引用，15s 三 tick/板投影的重复 fold 变
 * O(1) 查表；账本追加即新数组=自然失效。 */
const loadDirectivesFold = foldMemo(foldDirectives)
export function loadDirectives(stateDir: string): Directive[] {
  return loadDirectivesFold(readDirectiveEvents(stateDir))
}

/** The command fuse's worklist: draft commands no staff has taken yet.
 * V9.2：定时命令未到点（schedule 未 dispatched）不出队——引信看不到它。 */
export function pendingDirectives(directives: ReadonlyArray<Directive>): Directive[] {
  return directives.filter(d => d.status === 'draft' && !(d.schedule !== undefined && d.schedule.dispatchedAt === undefined))
}

/** V9.2 定时命令到点判定（纯函数，宿主 30s tick 调用）：anchor = 创建时刻，
 * nextRun ≤ now 即到点。一次性语义——dispatched 后永不再 due；存储的 cron
 * 失效（解析抛错）静默跳过，发布时校验已挡新增。 */
export function dueScheduledDirectives(directives: ReadonlyArray<Directive>, nowMs: number): string[] {
  const out: string[] = []
  for (const d of directives) {
    // 对抗审查 2026-09-23（插件仓回流）：只发 draft——已取消的定时令若不拦，
    // 每 15s 被重判到期、追加被终态守卫吞掉的 directive_dispatched，账本白涨
    // 废事件行（每天 +5760 行，永不自愈）。
    if (d.status !== 'draft') continue
    if (d.schedule === undefined || d.schedule.dispatchedAt !== undefined) continue
    const anchor = Date.parse(d.createdAt)
    if (!Number.isFinite(anchor)) continue
    try {
      const next = nextRunOf(d.schedule.cron, anchor)
      if (next !== undefined && next <= nowMs) out.push(d.id)
    } catch {
      // Stored cron turned invalid — creation-time validation guards new ones.
    }
  }
  return out
}

/** New directive ids: time-ordered, filesystem-safe, visually distinct from
 * task ids (`cmd-` prefix — the two must never be confusable on a card).
 * 对抗审查 2026-09-23（插件仓回流）：随机后缀 4→8 hex——同秒多令的碰撞概率
 * 再降四个数量级。 */
export function newDirectiveId(now: Date = new Date()): string {
  const pad = (n: number, w = 2): string => String(n).padStart(w, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `cmd-${stamp}-${crypto.randomUUID().slice(0, 8)}`
}
