/**
 * stardeck 大副外聘（HANDOFF 迭代候选①）：独立形态没有宿主引信（relay
 * 面缺位）——v0.1 的 draft 命令与定时令都靠「能调 MCP 的外部 agent」手动
 * 中继。本模块就是外聘大副的人事处：
 *   - staffWorklist（纯）：哪些命令需要大副动手——接令（分诊→按档位成案）/
 *     呈改计划 / 发布；
 *   - staffOrderFor（纯）：外聘征召令（staffPersonaText 人设正典 + stardeck
 *     MCP 接入面 + 逐件工单；接令工单内嵌 relayPromptFor 转达正典，快照门
 *     由 tests/staff.test.ts 的 fixtures 管辖——同 prompts-snapshot 纪律）；
 *   - spawnStaffAgent：框定 spawn（大副随舰队——复用 executor 三席无头框定
 *     法：opencode/pi/zcode；codex 实弹受阻回退 opencode。大副不是执行者：
 *     无 attemptId、无 war_submit，产出就是账本上的分诊/计划/发布）。
 * daemon 巡检外挂 staffTick（15s，config.staff 开关）：定时令到点补
 * directive_dispatched → 有工单且大副不在役 → spawn。等舰长定夺（计划
 * pending）不是大副的活——工单判定的「等」就是诚实。
 * @module stardeck/staff
 */

import type { Directive, DirectiveEvent, DirectiveGrade } from './directives.ts'
import { relayPromptFor, staffPersonaText, proxyCaptainPersonaText } from './prompts.ts'
import type { FeatureFlags } from './flags.ts'
import { readAttachMap, spawnHeadlessOpencode, spawnHeadlessPi, spawnHeadlessZcode, spawnHeadlessClaude, spawnHeadlessDsh, spawnHeadlessCodexStaff, type ExecutorSession } from './executor.ts'
import { readSessionHistory } from './history.ts'

export type StaffWorkKind = 'intake' | 'resolve' | 'plan' | 'publish'

export interface StaffWorkItem {
  commandId: string
  kind: StaffWorkKind
  /** 命令原文（工单展示用）。 */
  text: string
  /** 已分诊档位（plan/publish 单携带）。 */
  grade?: DirectiveGrade
  /** 计划态（plan/publish 单携带）。 */
  planStatus?: 'pending' | 'approved' | 'rejected'
  /** 舰长驳回理由（重拟工单随行——呈改计划的修改依据）。 */
  planRejectedReason?: string
  /** 最新计划稿（rejected 复用面/publish 依稿成书）。 */
  planText?: string
  /** 战线名（可选展示）。 */
  name?: string
  /** 澄清成案单携带：此前你方提问 / 舰长答复 / 轮次（resolved 单）。 */
  questions?: string[]
  answer?: string
  round?: number
  /** D24 签发任务书（publish 单携带）：舰长定稿五项——发布的唯一依据，逐字照抄。 */
  briefSigned?: { goal: string; background: string; acceptance: string; nonGoals: string; deliverables: string }
  /** D24 重拟单携带：被驳回的原稿五项（修订基线，不推翻重来）。 */
  briefDraft?: { goal: string; background: string; acceptance: string; nonGoals: string; deliverables: string }
}

/**
 * 大副工单（纯）。不出单的四类：终态（approved/cancelled）；未到点的定时令
 * （schedule 未 dispatched——引信语义，daemon tick 到点补）；计划待批
 * （plan pending——等舰长在命令卡上定夺，不是大副的活）；澄清挂起
 * （clarification pending——等舰长答复。工单空 ⇒ staffTick 退场罚时不触发：
 * 「等」就是诚实）。received/talking 但未分诊=接令中断重试（外聘形态无会话
 * 可续，重开一轮）；澄清 answered 且未呈计划=答复成案单（带问答史重开）。
 */
export function staffWorklist(directives: ReadonlyArray<Directive>): StaffWorkItem[] {
  const out: StaffWorkItem[] = []
  for (const d of directives) {
    if (d.status === 'approved' || d.status === 'cancelled') continue
    if (d.schedule !== undefined && d.schedule.dispatchedAt === undefined) continue
    const name = d.name !== undefined ? { name: d.name } : {}
    // 澄清挂起：等舰长答复——不出单（退场罚时的机械豁免就在这一行）。
    if (d.clarification?.status === 'pending') continue
    // 答复已入账且尚无在手计划稿：成案单（带问答史；已呈计划/已批的交常规
    // 路由——rejected 也走成案单，答复+驳回意见一并是重拟依据）。
    if (d.clarification?.status === 'answered' && (d.plan === undefined || d.plan.status === 'rejected')) {
      out.push({
        commandId: d.id, kind: 'resolve', text: d.text,
        questions: d.clarification.questions,
        ...(d.clarification.answer !== undefined ? { answer: d.clarification.answer } : {}),
        round: d.clarification.round,
        ...(d.plan !== undefined ? { planStatus: d.plan.status, planText: d.plan.text } : {}),
        ...(d.plan !== undefined && d.plan.reason !== undefined ? { planRejectedReason: d.plan.reason } : {}),
        ...(d.brief !== undefined ? { briefDraft: { goal: d.brief.goal, background: d.brief.background, acceptance: d.brief.acceptance, nonGoals: d.brief.nonGoals, deliverables: d.brief.deliverables } } : {}),
        ...name,
      })
      continue
    }
    if (d.grade === undefined) {
      out.push({ commandId: d.id, kind: 'intake', text: d.text, ...name })
      continue
    }
    if (d.grade === 'L0') {
      out.push({ commandId: d.id, kind: 'publish', text: d.text, grade: d.grade, ...name })
      continue
    }
    // L1/L2：先计划后做（staff-plan 硬门在 war_publish 工具侧）。D24 两档制：
    // L1 的呈批件=任务书本身（daemon 从 brief 代开 plan pending），签发后走
    // 本分支发布——发布工单携带签发文本（舰长可改），逐字照抄。
    if (d.plan === undefined || d.plan.status === 'rejected') {
      out.push({
        commandId: d.id, kind: 'plan', text: d.text, grade: d.grade,
        ...(d.plan !== undefined ? { planStatus: d.plan.status, planText: d.plan.text } : {}),
        ...(d.plan !== undefined && d.plan.reason !== undefined ? { planRejectedReason: d.plan.reason } : {}),
        ...(d.brief !== undefined ? { briefDraft: { goal: d.brief.goal, background: d.brief.background, acceptance: d.brief.acceptance, nonGoals: d.brief.nonGoals, deliverables: d.brief.deliverables } } : {}),
        ...name,
      })
    } else if (d.plan.status === 'approved') {
      out.push({
        commandId: d.id, kind: 'publish', text: d.text, grade: d.grade, planStatus: 'approved', planText: d.plan.text,
        ...(d.briefSigned !== undefined ? { briefSigned: { goal: d.briefSigned.goal, background: d.briefSigned.background, acceptance: d.briefSigned.acceptance, nonGoals: d.briefSigned.nonGoals, deliverables: d.briefSigned.deliverables } } : {}),
        ...name,
      })
    }
  }
  return out
}

// ---------- 澄清协议（2026-09-08）：输入成熟度预评 + 结构化块解析 ----------

/** D24 两档制：L1 呈批件渲染（纯）——任务书五项 → 可读呈批文本。daemon 在
 * L1 任务书入账后以此代开 plan pending（呈批件=任务书本身，签发走既有
 * /commands/plan；war_publish 硬门靠 plan approved 放行，协议零改动）。 */
export function renderBriefForSign(brief: { goal: string; background: string; acceptance: string; nonGoals: string; deliverables: string }): string {
  return [
    `目标：${brief.goal}`,
    `背景与约束：${brief.background}`,
    `验收标准：${brief.acceptance}`,
    `非目标：${brief.nonGoals}`,
    `交付物：${brief.deliverables}`,
  ].join('\n')
}

/** 输入成熟度四判型：vague=连要做什么都不明；missing-acceptance=缺验收；
 * missing-nongoals=缺边界；mature=五项自检无缺口。 */
export type InputVerdict = 'mature' | 'missing-acceptance' | 'missing-nongoals' | 'vague'

/**
 * 舰长命令对任务书五项的机械预评（纯，启发式）。角色是**预过滤而非裁决**：
 * verdict 只调制征召令的处置指引（缺什么点什么），最终问不问由大副按起草法
 * 自行判断——无歧义细节可自行补全的照常成案，不强问（问多了仪式吃掉小任务）。
 */
export function inputMaturityOf(text: string): { verdict: InputVerdict; gaps: string[] } {
  const t = text.trim()
  const hasAction = /做|加|修|写|建|删|改|重构|实现|发布|创建|更新|迁移|清理|支持|安装|配置|排查|交付|开发|翻译|部署|生成/.test(t)
  const hasAcceptance = /验收|标准|判据|退出码|测试|校验|直到|要求|必须|包含|通过|跑通|可运行|报错|检查|通过后/.test(t)
  const hasBoundary = /不要|别|不得|禁止|非目标|勿|避免|仅限|不许|只(许|能|改|做|动|碰)/.test(t)
  if (!hasAction && t.length < 24) return { verdict: 'vague', gaps: ['目标（要做什么）'] }
  if (!hasAcceptance) return { verdict: 'missing-acceptance', gaps: ['验收标准（怎么算完成）'] }
  if (!hasBoundary) return { verdict: 'missing-nongoals', gaps: ['非目标（明确不做什么）'] }
  return { verdict: 'mature', gaps: [] }
}

/** 大副最终答复里的结构化块：头行【澄清】（cmd-…）/【任务书】（cmd-…），
 * 正文归该块直至下一块头。解析器与收割全部纯函数——快照/单测管辖。 */
interface RawBlock { kind: '澄清' | '任务书'; commandId: string; lines: string[] }

function parseStaffBlocks(text: string): RawBlock[] {
  const out: RawBlock[] = []
  let cur: RawBlock | undefined
  for (const raw of text.split(/\r?\n/)) {
    const m = /^【(澄清|任务书)】[（(]((?:cmd-)?[A-Za-z0-9._-]+)[)）]/.exec(raw.trim())
    if (m !== null) {
      if (cur !== undefined) out.push(cur)
      cur = { kind: m[1] as RawBlock['kind'], commandId: m[2]!, lines: [] }
      continue
    }
    if (cur !== undefined) cur.lines.push(raw)
  }
  if (cur !== undefined) out.push(cur)
  return out
}

export interface ClarifyAsk {
  /** 原始行(剥编号,含选项标记)——账本 questions 存这个,板上完整可读。 */
  raw: string
  /** 问干(选项标记剥除后)。 */
  text: string
  /** 选项(「你帮我定」原样保留——舰长委托大副自答的信号);开放问=[]。 */
  options: string[]
}
export interface ClarifyBlock { commandId: string; asks: ClarifyAsk[] }
export interface BriefBlock { commandId: string; goal: string; background: string; acceptance: string; nonGoals: string; deliverables: string }

/** 选项标记解析(选择题式,2026-09-08):行内 ` A xxx / B yyy / C zzz` 段拆出
 * 选项数组;找不到标记=开放问(text=整行,options=[])。正典格式见
 * DESIGN.md D23「第三刀」段——解析从宽(标记识别失败=开放问,不硬拆)。 */
function splitAskLine(line: string): ClarifyAsk {
  const m = /\s?A[.、::]?\s+(\S.*)$/.exec(line)
  if (m === null) return { raw: line, text: line, options: [] }
  const text = line.slice(0, m.index).trim()
  const options = m[1]!
    .split(/\s+\/\s+/)
    .map(s => s.replace(/^[BC][.、::]?\s*/, '').trim())
    .filter(s => s !== '')
  return { raw: line, text: text === '' ? line : text, options }
}

/** 澄清轮数机械闸（D23 完整形态）：允许 2 轮问答——与征召令纪律「第 2 轮起
 * 必须定案」同数。第 3 轮起的澄清请求由收割层拒收（不入账+告警），命令停在
 * answered 态、成案单持续出——命令不死锁、也不被系统单方面弃案。 */
export const CLARIFY_ROUNDS_CAP = 2

/** 收割产物：events=可入账事件;rejectedClarifications=被机械闸拒收的过限澄清
 * （调用方告警——板面与日志都该知道大副想问而被闸下）。 */
export interface StaffHarvest { events: DirectiveEvent[]; rejectedClarifications: Array<{ commandId: string; round: number; questions: string[] }> }

/**
 * 大副最终答复 → 命令账本事件（纯核心，收割 glue 的解析+闸门层）：任务书优先
 * （同号既有任务书又澄清视为成案，澄清块弃）；澄清轮数过机械闸（clarifyRoundOf
 * 报告的既有轮数 +1 > CLARIFY_ROUNDS_CAP）的请求拒收。knownIds=本轮工单在册
 * 命令号：块点名未知命令号一律忽略（防幻觉写账）。
 */
export function staffHarvestEventsFromText(text: string, knownIds: ReadonlySet<string>, clarifyRoundOf: (commandId: string) => number, now = new Date()): StaffHarvest {
  const ts = now.toISOString()
  const events: DirectiveEvent[] = []
  const rejectedClarifications: StaffHarvest['rejectedClarifications'] = []
  const settled = new Set<string>()
  for (const b of briefBlocksOf(text)) {
    if (!knownIds.has(b.commandId) || settled.has(b.commandId)) continue
    settled.add(b.commandId)
    events.push({ type: 'directive_brief_ready', ts, directiveId: b.commandId, goal: b.goal, background: b.background, acceptance: b.acceptance, nonGoals: b.nonGoals, deliverables: b.deliverables })
  }
  for (const b of clarificationBlocksOf(text)) {
    if (!knownIds.has(b.commandId) || settled.has(b.commandId)) continue
    const nextRound = clarifyRoundOf(b.commandId) + 1
    if (nextRound > CLARIFY_ROUNDS_CAP) {
      rejectedClarifications.push({ commandId: b.commandId, round: nextRound, questions: b.asks.map(a => a.raw) })
      continue // 机械闸：过限请求不入账（调用方告警）
    }
    events.push({
      type: 'directive_clarification_requested', ts, directiveId: b.commandId,
      questions: b.asks.map(a => a.raw),
      options: b.asks.map(a => a.options),
    })
  }
  return { events, rejectedClarifications }
}

/**
 * 大副回合最终答复全文（D26 舰桥频道收割双写的取文面）：经 attach-map 定位
 * 本轮原生会话 → 末条 assistant 文本的纯提取。缺席/读取失败/无 assistant →
 * null（调用方诚实降级）。harvest 与舰桥双写共用一源——命令块解析与对话全文
 * 取自同一条末答，两账永不漂移。
 */
export function finalStaffReply(stateDir: string, agentId: string): string | null {
  const entry = readAttachMap(stateDir)[agentId]
  if (entry === undefined) return null
  let history: ReturnType<typeof readSessionHistory>
  try {
    history = readSessionHistory(entry.executor, entry.sessionId, entry.workspacePath)
  } catch {
    return null
  }
  const last = [...history.messages].reverse().find(m => m.role === 'assistant')
  if (last === undefined) return null
  const text = last.parts.filter(p => p.kind === 'text').map(p => p.text).join('\n')
  return text.trim() === '' ? null : text
}

/**
 * 大副退场收割（daemon staffTick 在大副进程退出时调用）：经 attach-map 定位
 * 本轮原生会话 → 读最终答复 → {@link staffHarvestEventsFromText}。attach 映射
 * 缺席/历史读取失败/无块 → 空数组（下轮工单重试语义接管——诚实降级，不硬凑）。
 * knownIds=本轮工单在册命令号；clarifyRoundOf=命令当前澄清轮数（机械闸依据）。
 */
export function harvestStaffDirectiveEvents(stateDir: string, agentId: string, knownIds: ReadonlySet<string>, clarifyRoundOf: (commandId: string) => number, now = new Date()): StaffHarvest {
  const text = finalStaffReply(stateDir, agentId)
  if (text === null) return { events: [], rejectedClarifications: [] }
  return staffHarvestEventsFromText(text, knownIds, clarifyRoundOf, now)
}

/** 澄清块解析（纯）：数字/连字符列表行=问题；行内 ` A x / B y / C z` 段=选项
 * （选择题式）。零问题=大副没按格式来——弃块（工单重试语义接管，不硬凑半块
 * 入账）。 */
export function clarificationBlocksOf(text: string): ClarifyBlock[] {
  const out: ClarifyBlock[] = []
  for (const b of parseStaffBlocks(text)) {
    if (b.kind !== '澄清') continue
    const asks = b.lines
      .map(l => l.trim())
      .filter(l => /^(?:\d+[.、)）]|[-*•])/.test(l))
      .map(l => splitAskLine(l.replace(/^(?:(?:\d+[.、)）]|[-*•])\s*)+/, '').trim()))
      .filter(a => a.raw !== '')
    if (asks.length > 0) out.push({ commandId: b.commandId, asks })
  }
  return out
}

/** 五项标签(宽容变体):GLM 实弹常把任务书写成 markdown 列表(`- 目标：…`),
 *  且在标签与冒号之间插括号注释(「非目标（起草法补全）：…」)——标签前容忍
 *  列表符、编号前缀(`1. **目标**：`,glm-5.3-flash 实弹变体)、强调包裹
 *  (`**目标**：`)、标签后容忍同行修饰,值=冒号后内容(修饰注释保留在值里,
 *  「原令未指明」这类大副标注是任务书的诚实部分)。 */
const BRIEF_LABELS: ReadonlyArray<readonly [key: keyof Omit<BriefBlock, 'commandId'>, re: RegExp]> = [
  ['goal', /^(?:\d{1,2}[.、)]\s*)?(?:[-*•]\s*)?(?:\*{1,3}|_{1,3})?目标[^:\n]*[:：]/],
  ['background', /^(?:\d{1,2}[.、)]\s*)?(?:[-*•]\s*)?(?:\*{1,3}|_{1,3})?背景(?:与约束)?[^:\n]*[:：]/],
  ['acceptance', /^(?:\d{1,2}[.、)]\s*)?(?:[-*•]\s*)?(?:\*{1,3}|_{1,3})?验收(?:标准)?[^:\n]*[:：]/],
  ['nonGoals', /^(?:\d{1,2}[.、)]\s*)?(?:[-*•]\s*)?(?:\*{1,3}|_{1,3})?非目标[^:\n]*[:：]/],
  ['deliverables', /^(?:\d{1,2}[.、)]\s*)?(?:[-*•]\s*)?(?:\*{1,3}|_{1,3})?(?:交付物|交付)[^:\n]*[:：]/],
]

/** 任务书块解析（纯）：五项标签行（值可多行，直至下一标签）。**五项缺一即
 * 弃**——协议完整性强排，半本任务书比没有更危险（误导后续成案轮）。 */
export function briefBlocksOf(text: string): BriefBlock[] {
  const out: BriefBlock[] = []
  for (const b of parseStaffBlocks(text)) {
    if (b.kind !== '任务书') continue
    const fields: Partial<Record<keyof Omit<BriefBlock, 'commandId'>, string[]>> = {}
    let cur: keyof Omit<BriefBlock, 'commandId'> | undefined
    for (const line of b.lines) {
      const trimmed = line.trim()
      const hit = BRIEF_LABELS.find(([, re]) => re.test(trimmed))
      if (hit !== undefined) {
        cur = hit[0]
        // 值=剥编号前缀、列表符、强调包裹、标签词(含变体)与冒号;括号注释保留(「原令未指明」是诚实标注)。
        const stripped = trimmed
          .replace(/^(?:\d{1,2}[.、)]\s*)?/, '')
          .replace(/^(?:[-*•]\s*)?/, '')
          .replace(/^(?:\*{1,3}|_{1,3})/, '')
          .replace(/^(?:目标|背景与约束|背景|验收标准|验收|非目标|交付物|交付)/, '')
          .replace(/^(（[^）]*）)(?:\*{1,3}|_{1,3})?[:：]/, '$1：') // 括号注释+强调同现：归一到旧形（注释保留在值里）
          .replace(/^(?:\*{1,3}|_{1,3})?[:：]\s*/, '')
          .trim()
        fields[cur] = [stripped]
      } else if (cur !== undefined && trimmed !== '') {
        fields[cur]!.push(trimmed)
      }
    }
    const get = (k: keyof Omit<BriefBlock, 'commandId'>): string => (fields[k] ?? []).join('\n').trim()
    const goal = get('goal')
    const background = get('background')
    const acceptance = get('acceptance')
    const nonGoals = get('nonGoals')
    const deliverables = get('deliverables')
    if (goal === '' || background === '' || acceptance === '' || nonGoals === '' || deliverables === '') continue
    out.push({ commandId: b.commandId, goal, background, acceptance, nonGoals, deliverables })
  }
  return out
}

/**
 * 舰桥频道工单附页（D26 建、D27 转正为代理舰长席数据面）：未答新话+近期对话史
 * （携史=全席逻辑常驻兜底）+舰队速览（digest 快照，报战况的数据底料）。措辞与
 * 结构属快照门管辖（staff-snapshots / proxy-snapshots）。
 */
export interface StaffChatOrder {
  /** 舰长未答新话（时间序，含 ts 仅审计——渲染不进提示词）。 */
  pending: ReadonlyArray<{ text: string; ts: string }>
  /** 近期对话史（bridgeHistoryWindow 产物：you=舰长 / manager=对话者（大副/代理舰长） / system=战报）。 */
  history: ReadonlyArray<{ role: 'you' | 'manager' | 'system'; text: string }>
  /** 舰队速览 JSON 快照（bridgeDigest 产物的 stringify）。 */
  digest: string
  /** 近期账本切片（D28 知识面：ledgerSlice 产物的一行式 stringify——时间序摘要流，查旧事以此为准）。 */
  ledger: string
}

/**
 * 外聘大副征召令（纯；措辞改动必须过 tests/staff.test.ts 快照门——
 * `WARROOM_UPDATE_SNAPSHOTS=1 node --import tsx --test tests/staff.test.ts`）。
 * 接令工单内嵌 relayPromptFor 正典（分诊纪律+起草法全文随旗面），续办
 * 工单只给增量指引——不改正典措辞。D27：聊天职责移交代理舰长席
 * （proxyOrderFor）——大副回归纯舰务（0.2.x 形态）。
 */
export function staffOrderFor(items: ReadonlyArray<StaffWorkItem>, flags: FeatureFlags = {}, face: 'mcp' | 'pi-extension' | 'http' = 'mcp'): string {
  const surface = face === 'mcp'
    ? '【stardeck MCP 接入面】你是 stardeck 舰的外聘大副——本进程已通过 MCP 桥（server 名 stardeck）直连舰桥，war_* 工具全量可用。大副侧动词：war_triage 报档位、war_plan 呈计划、war_publish 发布任务书（务必携带 commandId，发布后命令卡自动标记已批准）。你没有 war_claim/war_submit——那是外勤执行者的出口；你的产出就是账本上的分诊、计划与发布，不要试图替外勤交证。'
    : face === 'http'
      ? '【stardeck 工具接入面】你是 stardeck 舰的外聘大副——本进程经 HTTP 直连舰桥（zcode/codex/dsh 无头形态不加载项目 MCP 或 MCP 工具不进模型面：若本进程工具面里没有 war_* 工具，一律走这条通道，不要探测别的端口）。POST 端点=环境变量 STARDECK_HTTP 的值 + "/warroom/api/tools/call"；请求体 JSON：{"name":"<工具名>","arguments":{…},"agentId":环境变量 STARDECK_AGENT 的值}。必须用 node（process.execPath 或 node 脚本）发请求，恒 UTF-8——禁用 Windows 控制台 curl 拼 JSON（GBK 编码会把中文拼成乱码，乱码哨会拒收并打回重交）。大副侧动词：war_triage 报档位、war_plan 呈计划、war_publish 发布任务书（务必携带 commandId，发布后命令卡自动标记已批准）、war_board 看全局、war_abandon_command 弃案。你没有 war_claim/war_submit——那是外勤执行者的出口；你的产出就是账本上的分诊、计划与发布，不要试图替外勤交证。'
      : '【stardeck 工具接入面】你是 stardeck 舰的外聘大副——本进程已由 stardeck 扩展注册大副侧工具（war_triage / war_plan / war_publish / war_board / war_abandon_command，经 HTTP 回连舰桥，与 MCP 同名同义）。大副侧动词：war_triage 报档位、war_plan 呈计划、war_publish 发布任务书（务必携带 commandId，发布后命令卡自动标记已批准）。你没有 war_claim/war_submit——那是外勤执行者的出口；你的产出就是账本上的分诊、计划与发布，不要试图替外勤交证。'
  const sections: string[] = [
    staffPersonaText(0),
    '',
    surface,
    '',
    `【本轮工单】共 ${items.length} 件，逐件办结（顺序处理，不挑单）：`,
  ]
  let n = 0
  for (const item of items) {
    if (item.kind !== 'intake') continue
    n += 1
    const maturity = inputMaturityOf(item.text)
    const maturityLine = maturity.verdict === 'mature'
      ? '系统预评：成熟（五项自检无缺口）——照常分诊成案，除非发现真缺口，不要多问。'
      : `系统预评：${maturity.verdict}——缺口：${maturity.gaps.join('、')}。`
    sections.push(`\n${divider(n, '接令：分诊 → 按档位成案')}\n${relayPromptFor({ id: item.commandId, text: item.text, createdAt: '', status: 'draft' }, flags)}`)
    sections.push([
      `【接令第一动作：输入成熟度评估】${maturityLine}`,
      '按任务书五项自检舰长命令（目标 / 背景与约束 / 验收标准 / 非目标 / 交付物）：',
      '- 缺口属起草法可自行补全的无歧义细节 → 直接补全，照常分诊成案，不要多问。',
      '- 涉及舰长独有上下文的缺口（此前对话、口头约定、未指明的对象——如「上次说的那个问题」）→ 不可自补，必须澄清。',
      '- 验收标准不可判定、或关键信息缺失无法成案 → 本轮不分诊不呈批，最终答复末尾输出澄清块（格式逐字如下，系统据此入账挂起）：',
      `【澄清】（${item.commandId}）`,
      '1. <问题——只问影响成案的关键缺口，至多 3 问>；能给出候选答案就附选项：A <选项一> / B <选项二> / C 你帮我定',
      '选项让舰长点选即答（收答更快）；确属开放的才裸问。本进程随澄清块退出即办结——舰长答复后系统另开一轮让你定案，不要空等。',
      // D23 翻译显性化（V21.4）：成熟命令也把「审核+翻译」的产物亮在板上——
      // 成案前输出任务书块，舰长看到自己的强目标被翻译成了什么。
      '- 命令成熟（含走快道的）同样必须在最终答复末尾输出任务书块（五项、格式同办结纪律；按舰长强目标翻译，缺口按起草法补全并注明）——缺块的办结不算办结。',
      // D24 两档制：L1 签发档纪律——呈批件就是任务书本身，产出后停轮等签。
      '- 分诊档位只报 L0/L1（L2 已退役）。风险信号（不可逆删除、删改共享或系统文件、大范围重构、舰长用「??先看方案」标记）→ 报 L1：输出任务书块后本轮即办结——不要 war_plan、不要 war_publish，系统会把任务书呈舰长签发（舰长可逐项修改），签发后另开一轮叫你发布。',
    ].join('\n'))
  }
  for (const item of items) {
    if (item.kind !== 'resolve') continue
    n += 1
    sections.push([
      `\n${divider(n, '答复成案')}`,
      `命令号 ${item.commandId}（澄清第 ${item.round ?? 1} 轮已获舰长答复）`,
      `命令原文：「${item.text}」`,
      ...(item.questions !== undefined && item.questions.length > 0 ? [`此前你方澄清：\n${item.questions.map((q, i) => `${i + 1}. ${q}`).join('\n')}`] : []),
      `舰长答复：「${item.answer ?? ''}」`,
      '（舰长答复可能形如「1A;2B;3 <自由文本>」——编号+字母即其对第 N 问的选项选择；含自由文本的按文本理解。）',
      ...(item.planRejectedReason !== undefined ? [`（另：上一稿计划被舰长驳回——「${item.planRejectedReason}」，修订要点一并吸收）`] : []),
      '【处理】结合答复定案——最终答复末尾先输出任务书块（五项齐、格式逐字如下，系统据此入账）：',
      `【任务书】（${item.commandId}）`,
      '目标：<一句话>',
      '背景与约束：<背景与不许碰的边界>',
      '验收标准：<可判定的完成定义>',
      '非目标：<明确不做的>',
      '交付物：<产物清单>',
      '再按复杂度走流程：L0 war_publish 直发（务必携带 commandId；发布时 brief 字段按行写「背景与约束：…／非目标：…／交付物：…」三行——保留字面标签别改写成叙述，验收字段写验收标准）；L1 输出任务书块后本轮停——不要 war_plan、不要 war_publish，等舰长签发后系统另开发布轮。确实仍不可成案才允许再出澄清块——第 2 轮起必须定案或 war_abandon_command，不得再问。',
    ].join('\n'))
  }
  for (const item of items) {
    if (item.kind !== 'plan') continue
    n += 1
    if (item.briefDraft !== undefined) {
      // D24 两档制：L1 任务书被驳回——按舰长意见重拟（原稿随单），仍是「输出
      // 任务书块后停」的签发流；呈批、签发、发布都由系统接管。
      sections.push([
        `\n${divider(n, '重拟任务书')}`,
        `命令号 ${item.commandId}（档位 ${item.grade ?? 'L1'}，上一稿任务书被舰长驳回）`,
        `命令原文：「${item.text}」`,
        `舰长驳回意见：「${item.planRejectedReason ?? '请修订重呈'}」——按此修订重拟。`,
        `被驳回的原稿五项（修订基线，别推翻重来）：\n目标：${item.briefDraft.goal}\n背景与约束：${item.briefDraft.background}\n验收标准：${item.briefDraft.acceptance}\n非目标：${item.briefDraft.nonGoals}\n交付物：${item.briefDraft.deliverables}`,
        '【处理】按意见修订后，最终答复末尾输出新任务书块（五项、格式逐字见办结纪律，系统据此入账并重新呈舰长签发）。不要 war_plan、不要 war_publish——本单到「新任务书块输出」即办结。',
      ].join('\n'))
      continue
    }
    sections.push([
      `\n${divider(n, '呈改计划')}`,
      `命令号 ${item.commandId}（档位 ${item.grade ?? 'L1'}${item.planStatus === 'rejected' ? '，上一稿计划被舰长驳回' : '，尚未呈报计划'}）`,
      `命令原文：「${item.text}」`,
      ...(item.planText !== undefined ? [`上一稿计划（${item.planStatus === 'rejected' ? '被驳回——按舰长驳回意见修订后重呈' : '存档'}）：${item.planText}`] : []),
      ...(item.planRejectedReason !== undefined ? [`舰长驳回意见：「${item.planRejectedReason}」——按此修订再呈`] : []),
      '【处理】先勘察（war_board 看任务栏全局；需要理解目标项目就读其工作区——你脚下的目录只是作战位，不是目标项目），再 war_plan({command_id, plan}) 呈一页纸计划：目标、≤5 步骤、涉及工作区、风险与回退（≥10 字）。舰长批准后系统会另开一轮叫你发布——本单到「已呈待批」即办结。',
    ].join('\n'))
  }
  for (const item of items) {
    if (item.kind !== 'publish') continue
    n += 1
    if (item.briefSigned !== undefined) {
      // D24 两档制：签发发布——舰长定稿文本是唯一依据，逐字照抄不改写。
      const s = item.briefSigned
      sections.push([
        `\n${divider(n, '发布（签发件）')}`,
        `命令号 ${item.commandId}（档位 ${item.grade ?? 'L1'}）任务书已获舰长签发——按下述签发文本 war_publish 发布（务必携带 commandId=${item.commandId}）：brief 字段逐字写「背景与约束；非目标；交付物」三行内容，acceptance 字段逐字写「验收标准」，标题取自「目标」一句话。不要改写、不要增删——舰长签的是什么，发布的就是什么。`,
        `命令原文：「${item.text}」`,
        `签发任务书五项：\n目标：${s.goal}\n背景与约束：${s.background}\n验收标准：${s.acceptance}\n非目标：${s.nonGoals}\n交付物：${s.deliverables}`,
        `发布成功后，最终答复末尾必须输出该命令的任务书块（五项=签发文本，见办结纪律）——缺块不算办结。`,
      ].join('\n'))
    } else if (item.planStatus === 'approved' && item.planText !== undefined) {
      sections.push([
        `\n${divider(n, '发布')}`,
        `命令号 ${item.commandId}（档位 ${item.grade ?? 'L1'}）计划已获舰长批准——按批准的计划成任务书，war_publish 发布（务必携带 commandId=${item.commandId}；标题一句话、brief 写背景/指引/边界、验收 ≤5 条可判定项，过系统 lint）。`,
        `命令原文：「${item.text}」`,
        `已批计划全文：${item.planText}`,
        `发布成功后，最终答复末尾必须输出该命令的任务书块（五项，见办结纪律）——缺块不算办结。`,
      ].join('\n'))
    } else {
      sections.push([
        `\n${divider(n, '发布')}`,
        `命令号 ${item.commandId} 已判 L0（简单直发）：按起草法直接 war_publish 轻任务书（标题一句话、brief 两三句、验收 ≤3 条可判定项，务必携带 commandId=${item.commandId}，无需舰长批准）。`,
        `命令原文：「${item.text}」`,
        `发布成功后，最终答复末尾必须输出该命令的任务书块（五项，见办结纪律）——缺块不算办结。`,
      ].join('\n'))
    }
  }
  sections.push([
    '',
    '【办结纪律】逐件推进到终态之一：已发布（war_publish 成功）/ 已呈任务书待舰长签发（最终答复含任务书块，L1 档到此办结——签发后系统另开发布轮）/ 已澄清待答复（最终答复含澄清块，等舰长答复后系统另开成案轮）/ 确实无法成案（war_abandon_command 附一句人话原因——慎用）。凡已发布或已呈批的命令，最终答复必须包含该命令的【任务书】块（五项：目标/背景与约束/验收标准/非目标/交付物，头行【任务书】（命令号））——它是审核与翻译的入账凭证，缺块的办结不算办结。全办结即收工退出，不空转等待。发布被 lint 拦就按报错文案修稿重发；工具报错即纠错指引。禁止伪造账本、禁止对已终态命令动手、禁止替外勤执行者交证。',
  ].join('\n'))
  return sections.join('\n')
}

function divider(n: number, label: string): string {
  return `── 工单 ${n}（${label}）──`
}

// ---------- 代理舰长席（D27）：征召令 + 【命令】/【定夺】块解析 ----------

/** 代理舰长单轮收割的【命令】块上限——防幻觉风暴（超出部分弃收+告警）。 */
export const PROXY_COMMAND_BLOCKS_CAP = 5

/**
 * 代理舰长征召令（纯；措辞改动必须过快照门——tests/staff-snapshots/
 * proxy-order.txt）。无工单概念：一轮=回应舰长新话；数据面复用
 * {@link StaffChatOrder}（同一承运层）。verdictAuthorized=舰长显式授权
 * 代定夺（STARDECK_PROXY_VERDICT 旗，daemon 注入）——授权段仅此时在场。
 */
export function proxyOrderFor(chat: StaffChatOrder, opts: { verdictAuthorized?: boolean } = {}): string {
  const roleWord = (r: 'you' | 'manager' | 'system'): string => (r === 'you' ? '舰长' : r === 'manager' ? '你' : '战报')
  const historyLines = chat.history.length > 0
    ? chat.history.map(h => `${roleWord(h.role)}：${h.text.replaceAll('\n', ' ')}`).join('\n')
    : '（此前无对话——舰长第一次发话，自我介绍一句再答。）'
  const ledgerText = chat.ledger.trim() === '' ? '（空——新账本，暂无历史事件。）' : chat.ledger
  const sections: string[] = [
    proxyCaptainPersonaText(),
    '',
    '【产出说明】本进程没有任何写工具（也不需要）：你的最终答复就是全部产出——答复正文是给舰长的话（系统原文转达）；要落命令、给图景、行管理时在答复末尾附对应结构化块（系统收割代执行，全部入账可审计）。',
    '',
    '── 舰桥频道（舰长发话）──',
    '舰长不进看板，只在这个频道和你说话——下令、问战况、问概念、闲聊都在这里。',
    `【近期对话】（延续上下文，不要失忆）\n${historyLines}`,
    `【舰长新话（待答）】\n${chat.pending.map((m, i) => `${i + 1}. ${m.text.replaceAll('\n', ' ')}`).join('\n')}`,
    `【舰队速览】（系统快照，报战况以此为准——数据不编造）\n${chat.digest}`,
    `【舰队日志】（近期账本切片，时间序——查旧事/前因后果以此为准）\n${ledgerText}`,
    '【只读通道】速览/日志不够答时，可用 node 发 GET 查证（恒 UTF-8，禁用 Windows 控制台 curl）：端点=环境变量 STARDECK_HTTP 的值 + 路径。三个只读端点：/warroom/api/board（全板投影）、/warroom/api/bridge/digest（全况速览）、/warroom/api/ledger?limit=50&scope=both（账本尾查，scope=directive|task|both）。只许 GET——一切写操作只能靠结构化块（系统代执行），不要发任何 POST。',
    '【命令块格式】要落命令时，答复末尾按此格式（一令一块，可多块；舰长只是问或聊时不要硬凑）：',
    '【命令】',
    '<命令文本：按任务令起草法成形的强目标命令——目标明确、边界清楚、可验收；舰长原话是意图，你要翻译成专业命令，不是照抄>',
    '【图景块格式】讲复杂态势（多条线并进/全况复盘/前后对比）时可附一页图景给舰长直观看（简单问题不配图，舰长问一句就别画）：',
    '【图景】',
    '# <标题>',
    '<一两句摘要（给舰长的话）>',
    '```timeline',
    '- <时:分 或日期> <事件一句话>',
    '```',
    '```stats',
    '<键>: <数值>',
    '```',
    '```cards',
    '<命令号或任务号> | <状态> | <一句话>',
    '```',
    '（三个组件可按需取舍，至少一个；timeline 按时间升序；cards 里的编号必须真实来自速览/日志/只读通道——系统逐一对账，对不上整页拒收。）',
    '【管理块格式】舰长表达管理意图（撤令/重派/停定时令/换席）时落对应块（系统代执行并回报结果；每轮至多 3 块）：',
    '【撤令】（<命令号>）',
    '<一句理由>',
    '【重派】（<任务号>）',
    '<一句理由>',
    '【定时令】（<命令号>）停',
    '【绑席】（<席位，如 opencode>）',
    '<模型串可省略，如 zai-coding-plan/glm-5.3——省略=沿用当前模型>',
    '【处理】问战况→按速览/日志讲，点出 pendingDecisions 里等舰长定夺的事项，复杂态势可配【图景】；要下令→意图确认清楚后落【命令】块（一次可多条，逐条独立）；管理意图→对应管理块；问舰队/星舰概念→直接讲解；纯闲聊→自然回应。',
    '【回话体例】以上块语法是你手里的工具，不要在回话里整段复述机制说明——回话保持对话体：结论先行、要点简洁，机制用到哪样当场教那一句；舰长没问的不预教。回答前先看【近期对话】里自己最近说过什么：同一问题已答过就不整段重答，只补增量。',
  ]
  if (opts.verdictAuthorized === true) {
    sections.push(
      '【定夺授权】舰长已显式授权你代行定夺（本轮回执随行）：对速览 pendingDecisions 里 review 态（已交证待验收）的任务，确凿达成时可出【定夺】块收官——必须呈证据与理由；不确定或超范围的一律呈舰长，不代行。',
      '【定夺块格式】',
      '【定夺】（<taskId>）通过',
      '<理由与证据摘要（来自速览/战报的既有点查证）>',
    )
  }
  return sections.join('\n')
}

/** 代理舰长块骨架：【命令】/【图景】（无参）或【定夺】/管理块（带参）头行，
 * 正文至下一块头/文末。头行容忍 markdown 强调包裹（`**【命令】**`——glm-5.3
 * 风格变体，实弹教训在档）。【命令】头行另容忍两种同族方差（解析从宽，
 * live 实弹教训：flash 把头缀在散文行尾）：①头落在散文行尾、命令体在下一行
 * ——散文前缀弃入回话不入命令体；②头+空白+命令体同行（「【命令】是什么」
 * 这类行首引用无空白不算）。其余块头保持行首锚定不放宽。 */
type ProxyBlockKind = '命令' | '定夺' | '图景' | '撤令' | '重派' | '定时令停' | '绑席'
interface RawProxyBlock { kind: ProxyBlockKind; arg?: string; verdict?: '通过' | '打回'; lines: string[] }

function stripEmphasisLine(s: string): string {
  // 分场景锚定（2026-12 审计轮）：行首/行尾包裹照剥（glm-5.3 风格容忍）；头行
  // 中段的强调只剥紧贴【】的闭包裹（`**【撤令】**（cmd-x）`——D28 容忍测试的
  // 承重语义），不再无差别吞行中段（含 `_` 的 id 如 `cmd-abc_123` 曾被吃成
  // `cmd-abc123`、行中加粗被咬掉半对）。
  return s
    .replace(/^(\*{1,3}|_{1,3})/, '')
    .replace(/(\*{1,3}|_{1,3})$/, '')
    .replace(/\*{1,3}(?=【)/, '')
    .replace(/(?<=】)\*{1,3}/, '')
    .trim()
}

function parseProxyBlocks(text: string): RawProxyBlock[] {
  const out: RawProxyBlock[] = []
  let cur: RawProxyBlock | undefined
  for (const raw of text.split(/\r?\n/)) {
    const line = stripEmphasisLine(raw.trim())
    const command = /【命令】\s*$/.test(line)
    const commandInline = command ? null : /^【命令】\s+(\S.*)$/.exec(line)
    const isCommand = command || commandInline !== null
    const scene = /^【图景】\s*$/.test(line)
    const verdict = /^【定夺】[（(]((?:\d{4}\d{2}\d{2}-)?[A-Za-z0-9._-]+)[)）]\s*(通过|打回)\s*$/.exec(line)
    const abandon = /^【撤令】[（(]((?:cmd-)?[A-Za-z0-9._-]+)[)）]\s*$/.exec(line)
    const retry = /^【重派】[（(]((?:\d{4}\d{2}\d{2}-)?[A-Za-z0-9._-]+)[)）]\s*$/.exec(line)
    const halt = /^【定时令】[（(]((?:cmd-)?[A-Za-z0-9._-]+)[)）]\s*停\s*$/.exec(line)
    const bind = /^【绑席】[（(]([A-Za-z0-9_-]+)[)）]\s*$/.exec(line)
    if (isCommand || scene || verdict !== null || abandon !== null || retry !== null || halt !== null || bind !== null) {
      if (cur !== undefined) out.push(cur)
      cur = isCommand
        ? { kind: '命令', lines: commandInline !== null ? [commandInline[1]] : [] }
        : scene
          ? { kind: '图景', lines: [] }
          : verdict !== null
            ? { kind: '定夺', arg: verdict[1], verdict: verdict[2] as '通过' | '打回', lines: [] }
            : abandon !== null
              ? { kind: '撤令', arg: abandon[1], lines: [] }
              : retry !== null
                ? { kind: '重派', arg: retry[1], lines: [] }
                : halt !== null
                  ? { kind: '定时令停', arg: halt[1], lines: [] }
                  : { kind: '绑席', arg: bind![1], lines: [] }
      continue
    }
    if (cur !== undefined && /^【.+】/.test(line)) {
      // 其他结构化块（任务书/澄清等）同样终止当前块——代理舰长终答不该有它们，防御性收边。
      out.push(cur)
      cur = undefined
      continue
    }
    if (cur !== undefined) cur.lines.push(raw)
  }
  if (cur !== undefined) out.push(cur)
  return out
}

/**
 * 代理舰长终答 → 【命令】文本列表（纯，收割核心）。空块/超 2000 字块弃收
 * （与 POST /commands 同规——命令上限就是通道上限）；至多 {@link
 * PROXY_COMMAND_BLOCKS_CAP} 条（防幻觉风暴，调用方告警弃收部分）。
 */
export function proxyCommandBlocksOf(text: string): { commands: string[]; dropped: number } {
  const commands: string[] = []
  let dropped = 0
  for (const b of parseProxyBlocks(text)) {
    if (b.kind !== '命令') continue
    const body = b.lines.join('\n').trim()
    if (body === '' || body.length > 2000) {
      dropped += 1
      continue
    }
    if (commands.length >= PROXY_COMMAND_BLOCKS_CAP) {
      dropped += 1
      continue
    }
    commands.push(body)
  }
  return { commands, dropped }
}

/** 代理舰长【定夺】块：taskId+判定+理由（理由=块正文，可空——审计可见）。 */
export interface ProxyVerdictBlock { taskId: string; pass: boolean; reason: string }

/** 终答 → 【定夺】块列表（纯）。授权门在调用方（flag+身份）；这里只解析。 */
export function proxyVerdictBlocksOf(text: string): ProxyVerdictBlock[] {
  const out: ProxyVerdictBlock[] = []
  for (const b of parseProxyBlocks(text)) {
    if (b.kind !== '定夺' || b.arg === undefined) continue
    out.push({ taskId: b.arg, pass: b.verdict === '通过', reason: b.lines.join('\n').trim() })
  }
  return out
}

/** 代理舰长【图景】草稿上限——超出弃收（渲染器另有组件级校验，这里只管体量）。 */
export const PROXY_SCENE_DRAFT_CAP = 6000

/** 终答 → 【图景】草稿（纯，每轮至多 1 份：一图胜千言，多图即噪声；多余/超限
 * 计入 dropped 由调用方告警）。草稿规格（标题+摘要+timeline/stats/cards 围栏）
 * 由 scene.ts 解析对账——这里只切块与体量闸。 */
export function proxySceneBlocksOf(text: string): { scene: string | null; dropped: number } {
  let scene: string | null = null
  let dropped = 0
  for (const b of parseProxyBlocks(text)) {
    if (b.kind !== '图景') continue
    const body = b.lines.join('\n').trim()
    if (body === '' || body.length > PROXY_SCENE_DRAFT_CAP) {
      dropped += 1
      continue
    }
    if (scene !== null) {
      dropped += 1
      continue
    }
    scene = body
  }
  return { scene, dropped }
}

/** 代理舰长管理块：撤令/重派/停定时令/绑席（D28 全部直落拍板——无旗，全审计）。 */
export interface ProxyManagementBlock { kind: '撤令' | '重派' | '定时令停' | '绑席'; id: string; reason: string }

/** 管理块单轮合计上限与单块理由上限（防幻觉风暴；超限弃收+告警）。 */
export const PROXY_MANAGEMENT_BLOCKS_CAP = 3
export const PROXY_MANAGEMENT_REASON_CAP = 300

/** 终答 → 管理块列表（纯）。理由=块正文（≤300 字；绑席块的「理由」位=可选模型串）。 */
export function proxyManagementBlocksOf(text: string): { blocks: ProxyManagementBlock[]; dropped: number } {
  const blocks: ProxyManagementBlock[] = []
  let dropped = 0
  for (const b of parseProxyBlocks(text)) {
    if (b.kind !== '撤令' && b.kind !== '重派' && b.kind !== '定时令停' && b.kind !== '绑席') continue
    if (b.arg === undefined) continue
    const reason = b.lines.join('\n').trim()
    if (reason.length > PROXY_MANAGEMENT_REASON_CAP) {
      dropped += 1
      continue
    }
    if (blocks.length >= PROXY_MANAGEMENT_BLOCKS_CAP) {
      dropped += 1
      continue
    }
    blocks.push({ kind: b.kind, id: b.arg, reason })
  }
  return { blocks, dropped }
}

export interface StaffSpawnArgs {
  /** 落地简报正文（staffOrderFor / proxyOrderFor 产物）。 */
  brief: string
  workspacePath: string
  http: string
  agentId: string
  model: string
  /** 大副随舰队（定案 2026-09-02）：staffExecutorFor 解析后的席别。 */
  executor: string
  executorBin: string
  stateDir: string
  /** V19.13 codex 垫片基址（codex 席大副的 GLM 直驱面；余席忽略）。 */
  codexShimBase?: string
  /** 舰队共享凭证 env（fleet-creds.fleetEnvFor 产物；缺省=不注入）。 */
  credEnv?: Record<string, string>
  /** D27 席位（缺省 staff=字节不变）：proxy=代理舰长席（title/日志前缀/无头
   *  指令换面；spawn 路径不另构——进程框定法全席共用）。 */
  role?: 'staff' | 'proxy'
}

/** 大副席别解析（纯）：**双席正典（V19.13）——可选舰队必须大副+外勤双接通**。
 * pi/zcode/claude/codex/dsh 各自框定（codex=http 面+垫片；dsh=http 面）；
 * 双席不全的（gemini/qwen 外勤未实弹且无大副通道）在舰队门即不可选，这里
 * 兜底回退 opencode 仅作防御，daemon 侧打点不静默。 */
export function staffExecutorFor(fleet: string): 'opencode' | 'pi' | 'zcode' | 'claude' | 'codex' | 'dsh' {
  if (fleet === 'pi' || fleet === 'zcode' || fleet === 'claude' || fleet === 'codex' || fleet === 'dsh') return fleet
  return 'opencode'
}

const STAFF_PROMPT = 'Mission: read the file .stardeck/brief.md at the workspace root and execute it now. You are the first mate (大副) of the stardeck fleet. The stardeck tools (war_*) are already connected. Process every work item in the brief to its terminal state (published / plan pending captain approval / abandoned with reason), then finish.'

const PROXY_PROMPT = 'Mission: read the file .stardeck/brief.md at the workspace root and execute it now. You are the acting captain (代理舰长) of the stardeck fleet — the captain\'s proxy in the bridge channel. You have no tools and need none: your final answer is the deliverable (a direct reply to the captain, plus optional 【命令】 blocks; 【定夺】 blocks only if the brief says verdict authority is granted). Then finish.'

/** 框定 spawn 外聘席位（进程即生命——退出由 daemon tick 回收语义接管）。
 * 大副随舰队：zcode=--prompt --json+.mcp.json 桥；pi=--approve -p+大副侧扩展
 * （禁出口协议三件）；opencode=--auto --format json+MCP 注入（codex 回退至此）。
 * attachTaskId=agentId：行钩/退场扫描捕获原生会话号入 attach-map（键=
 * staff-<id> / proxy-<id>）——板上「任务会话」钮独立形态跳转的数据源。
 * D27：role='proxy' 换 title/日志前缀/无头指令（代理舰长无工具面——pi 席
 * 不注扩展），spawn 路径全席共用不另构。 */
export async function spawnStaffAgent(args: StaffSpawnArgs): Promise<ExecutorSession> {
  const proxy = args.role === 'proxy'
  const common = {
    workspacePath: args.workspacePath,
    brief: args.brief,
    title: `${proxy ? 'stardeck:proxy:' : 'stardeck:staff:'}${args.agentId}`,
    http: args.http,
    agentId: args.agentId,
    stateDir: args.stateDir,
    role: proxy ? 'proxy' : 'staff',
    attachTaskId: args.agentId,
    prompt: proxy ? PROXY_PROMPT : STAFF_PROMPT,
    credEnv: args.credEnv,
  }
  if (args.executor === 'zcode') {
    // zcode 模型串不透传（引擎吃自身 config 的 provider 条目）。
    return spawnHeadlessZcode({ ...common, executorBin: args.executorBin })
  }
  if (args.executor === 'claude') {
    return spawnHeadlessClaude({ ...common, model: args.model, executorBin: args.executorBin })
  }
  if (args.executor === 'pi') {
    return spawnHeadlessPi({ ...common, model: args.model, executorBin: args.executorBin })
  }
  if (args.executor === 'dsh') {
    // dsh 模型串归一在适配器内（provider/id 形取 id；网关 env Z_AI_*→DEEPSEEK_* 映射）。
    return spawnHeadlessDsh({ ...common, model: args.model, executorBin: args.executorBin })
  }
  if (args.executor === 'codex') {
    // codex 大副（V19.13 双席正典）：http 面教学（exec 形态 MCP 工具不进模型
    // 面——D21 双证）+ shim provider 五旗（GLM 直驱）+ 线程号行钩捕获。
    return spawnHeadlessCodexStaff({ ...common, model: args.model, executorBin: args.executorBin, codexShimBase: args.codexShimBase })
  }
  return spawnHeadlessOpencode({ ...common, model: args.model, executorBin: args.executorBin })
}
