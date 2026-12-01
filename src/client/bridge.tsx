/**
 * 舰桥频道（D26，v0.3.0 对话范式）：聊天窗=默认脸面。舰长和一个经理人
 * （大副正典）对话——下令、问战况、问概念；机械战报与请示卡都推到这里。
 * 读投影红线内：消息流是 bridge.jsonl 的 fold 投影（SSE rev 驱动刷新），
 * 一切写走既有通道（/bridge/messages 入账、/commands/answer、/commands/plan、
 * tools/call war_close_task）；决策卡词汇复用 focusPage 词典（一处正典）。
 * 决策卡是独立组件实例（各持自己的编辑态）——hooks 不落在 map 回调里。
 * @module stardeck/client/bridge
 */

import { createElement, Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { answerCommand, abortLoop, closeTask, createCommand, decidePlan, fetchLoopView, recallBridgeMessage, saveLoopEffort, sendBridgeMessage, useWar, warBoardStore, type BoardCommand, type BoardTask, type BridgeChatMessage, type LoopView } from './data.ts'
import { activeCopy, subscribeSkin, skinId, subscribeLang, langId } from './copy.ts'
import { collectInbox, type InboxItem } from './inbox.ts'
import { clarifyCovered } from './clarify-gate.ts'
import { reportBody } from './views.tsx'

/** 频道消息 store：与 WarBoardStore 同纪律（SSE rev 驱动 + 15s 兜底轮询）。 */
class BridgeStore {
  private snapshot: BridgeChatMessage[] | null = null
  private live = '' // D32 打字机：内置 loop 在途文本（SSE {live} 帧驱动，终答入账即清）
  private liveTools: Array<{ label: string; done: boolean; detail?: string }> = [] // D33 段2：本轮工具步骤（D36 带 detail 摘要）
  private liveReasoning = '' // D36 思考流：reasoning 增量（空串也随帧清）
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
      this.timer = setInterval(() => { void this.tick() }, 15_000)
    }
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) {
        if (this.timer !== undefined) { clearInterval(this.timer); this.timer = undefined }
        this.closeStream()
      }
    }
  }

  getSnapshot = (): BridgeChatMessage[] | null => this.snapshot
  getLive = (): string => this.live
  getLiveTools = (): Array<{ label: string; done: boolean; detail?: string }> => this.liveTools
  getLiveReasoning = (): string => this.liveReasoning
  getError = (): string | null => this.error
  refresh = (): void => { void this.tick() }

  private openStream(): void {
    if (typeof EventSource === 'undefined') return
    try {
      const es = new EventSource('/warroom/api/events')
      es.onmessage = (ev: MessageEvent<string>) => {
        try {
          const frame = JSON.parse(ev.data) as { rev?: string; live?: string; liveReasoning?: string; liveTools?: Array<{ label: string; done: boolean; detail?: string }> }
          let changed = false
          if (frame.live !== undefined && frame.live !== this.live) {
            this.live = frame.live
            changed = true
          }
          if (frame.liveReasoning !== undefined && frame.liveReasoning !== this.liveReasoning) {
            this.liveReasoning = frame.liveReasoning
            changed = true
          }
          if (frame.liveTools !== undefined && frame.liveTools !== this.liveTools) {
            this.liveTools = frame.liveTools
            changed = true
          }
          if (frame.rev !== undefined && frame.rev !== this.lastRev) {
            this.lastRev = frame.rev
            void this.tick()
          }
          if (changed) for (const l of this.listeners) l()
        } catch { /* malformed frame — poll covers */ }
      }
      this.source = es
    } catch { /* EventSource refused — poll stays */ }
  }

  private closeStream(): void {
    this.source?.close()
    this.source = undefined
    this.lastRev = undefined
  }

  private tickInFlight = false
  private tickQueued = false
  private async tick(): Promise<void> {
    // 单飞+合并（2026-12 性能刀）：SSE rev 帧/15s 安全轮询/动作后 refresh 三源
    // 同窗并发触发时，旧实现放任并发 fetch 且慢的旧响应可能后到覆写新板
    // （乱序回写）。在途期间的新触发只立 queued 旗，本轮结束后补跑一轮拿最新。
    if (this.tickInFlight) { this.tickQueued = true; return }
    this.tickInFlight = true
    try {
      do {
        this.tickQueued = false
        try {
          const res = await fetch('/warroom/api/bridge/messages')
          if (!res.ok) throw new Error(`bridge HTTP ${res.status}`)
          const body = await res.json() as { ok?: boolean; messages?: BridgeChatMessage[]; revision?: string }
          if (body.ok !== true || body.messages === undefined) throw new Error('bridge payload malformed')
          this.snapshot = body.messages
          if (body.revision !== undefined) this.lastRev = body.revision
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

export const bridgeStore = new BridgeStore()

function useBridge(): { messages: BridgeChatMessage[] | null; error: string | null; live: string; liveReasoning: string; liveTools: Array<{ label: string; done: boolean; detail?: string }> } {
  const messages = useSyncExternalStore(bridgeStore.subscribe, bridgeStore.getSnapshot, bridgeStore.getSnapshot)
  const error = useSyncExternalStore(bridgeStore.subscribe, bridgeStore.getError, bridgeStore.getError)
  const live = useSyncExternalStore(bridgeStore.subscribe, bridgeStore.getLive, bridgeStore.getLive)
  const liveReasoning = useSyncExternalStore(bridgeStore.subscribe, bridgeStore.getLiveReasoning, bridgeStore.getLiveReasoning)
  const liveTools = useSyncExternalStore(bridgeStore.subscribe, bridgeStore.getLiveTools, bridgeStore.getLiveTools)
  return { messages, error, live, liveReasoning, liveTools }
}

/** D33 段2：loop 工具机械名→舰长语（与 copy 词典同源；导出供单测钉映射）。 */
export function toolStepLabelOf(name: string): string {
  const bc = activeCopy().bridge
  if (name === 'read_board') return bc.toolBoard
  if (name === 'read_digest') return bc.toolDigest
  if (name === 'read_ledger') return bc.toolLedger
  return name
}

function hhmm(iso: string): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** D38.1（DSH 同法）：思考尾部一行——折叠态摘要行的实时预览，流式时肉眼可见
 *  它在想什么；展开才见全文。取最后一行非空文本，空串时摘要行只剩标题。 */
function reasoningPeek(s: string): string {
  const lines = s.trimEnd().split('\n')
  return (lines[lines.length - 1] ?? '').trim()
}

// ---------- 决策卡组件（各自持编辑态） ----------

interface CardProps {
  item: InboxItem
  busy: boolean
  /** 卡内动作统一出口：忙碌守卫+失败出声+双 store 刷新。 */
  act: (refId: string, fn: () => Promise<{ ok: boolean }>) => void
  onOpenBoard?: (commandId?: string) => void
}

/** D38.2 kbd 芯片（Raycast 同法）：⏎=Tab 聚焦后回车触发（button 原生行为），
 *  不骗键位——只挂主动作。 */
function kbdEnter(): ReactNode {
  return createElement('span', { className: 'war-kbd', title: activeCopy().bridge.kbdTabTitle }, '⏎')
}

function cardHead(label: string, title: string, refId: string): ReactNode {
  return createElement('div', { className: 'war-bcard-head' },
    createElement('span', { className: 'war-bcard-tag' }, label),
    createElement('span', { className: 'war-bcard-title', title: title }, title),
    createElement('span', { className: 'war-bcard-id' }, refId))
}

/** D29 critique P1：跨挂载草稿仓——chat/split/看板三态切换会重挂 BridgePane，
 *  在途输入/签发五项/澄清答复/打回理由若无仓则静默归零（决策面数据丢失：
 *  舰长签任务书切去分屏核对一眼，切回来五项全变回原稿且无提示）。模块级
 *  对象跨挂载存活；页面刷新即失（会话级草稿，不入账不越红线）。 */
const draftStore: {
  input: string
  cards: Record<string, { five?: Record<string, string>; note?: string; text?: string }>
} = { input: '', cards: {} }

/** 澄清答复卡：选择题药丸点选即记入「已选」人话摘要（D31 批判 P1：拼装码
 *  1A;2B 不再泄漏给舰长——裸码要求脑内维持编号映射，读屏念「1 A 分号」）。
 *  拼装码仍在内部 state 合成（draftStore 草稿兼容），提交时与补充说明拼合
 *  入账；自由输入走独立的补充说明框。 */
function ClarifyCard(props: CardProps & { cmd: BoardCommand }): ReactNode {
  const { item, cmd, busy, act } = props
  const bc = activeCopy().bridge
  const fp = activeCopy().focusPage
  const clar = cmd.clarification
  const [text, setText] = useState(() => draftStore.cards[item.refId]?.text ?? '')
  const [note, setNote] = useState(() => draftStore.cards[item.refId]?.note ?? '')
  const setTextBoth = (v: string): void => {
    setText(v)
    const slot = draftStore.cards[item.refId] ?? {}
    slot.text = v
    draftStore.cards[item.refId] = slot
  }
  const setNoteBoth = (v: string): void => {
    setNote(v)
    const slot = draftStore.cards[item.refId] ?? {}
    slot.note = v
    draftStore.cards[item.refId] = slot
  }
  const pick = (qi: number, letter: string): void => {
    setText(t => {
      const cleaned = t.replace(new RegExp(`(?:^|\\s)${qi + 1}[A-Z];?`, 'g'), '').trim()
      const addition = `${qi + 1}${letter};`
      const next = cleaned === '' ? addition : `${cleaned} ${addition}`
      setTextBoth(next)
      return next
    })
  }
  // 已选摘要：从拼装码解析回人话（1→日常工具箱仓；2→中文），坏码原样透传。
  const chosen: string[] = []
  for (const m of text.matchAll(/(\d{1,2})([A-Z]);/g)) {
    const qi = parseInt(m[1]!, 10) - 1
    const opt = clar?.options?.[qi]?.[m[2]!.charCodeAt(0) - 65]
      chosen.push(opt !== undefined ? opt : `${m[1]}${m[2]}`)
  }
  // D38.2 批判 P1 收口：半答闸——带选项的问题全被药丸覆盖、或附言另有自由
  // 作答，才可送达；只点一问就发=烧澄清轮数预算（CAP=2）。
  const sendable = clarifyCovered(text, clar?.options ?? []) || note.trim() !== ''
  const sendAnswer = (): void => {
    if (!sendable || busy) return
    act(item.refId, () => answerCommand(item.refId, `${text.trim()} ${note.trim()}`.trim(), 'bridge'))
  }
  return createElement('div', { className: 'war-bcard', 'data-bridge-card': 'clarify' },
    cardHead(bc.cardClarify, item.title, item.refId),
    createElement('ol', { className: 'war-clarify-q' },
      ...(clar?.questions ?? []).map((q, qi) => {
        // 双重编号治（UI 目检实抓）：大副产的问句自带「1. 」前缀，<ol> 又画
        // 一层列表号=「1. 1.」。stem 剥模型侧编号——序号语义由选项药丸的
        // 1A/2B 拼装承担，列表标记由 CSS 收掉。
        const stem = (q.split(/(?=A[.、::]?\s)/)[0] ?? q).replace(/^\d{1,2}[.、)]\s*/, '')
        const options = clar?.options?.[qi] ?? []
        return createElement('li', { key: qi },
          createElement('span', { className: 'war-clarify-stem' }, stem),
          options.length > 0
            ? createElement('span', { className: 'war-clarify-opts' }, ...options.map((opt, oj) => createElement('button', {
                key: oj, className: `war-btn war-clarify-opt${text.includes(`${qi + 1}${String.fromCharCode(65 + oj)}`) ? ' war-clarify-opt-on' : ''}`,
                type: 'button', title: fp.clarifyPickNote,
                onClick: () => { pick(qi, String.fromCharCode(65 + oj)) },
              }, opt)))
            : null,
        )
      })),
    chosen.length > 0
      ? createElement('p', { className: 'war-clarify-note', 'data-bridge-chosen': '1', role: 'status' }, `${bc.chosenLabel}${chosen.join('；')}`)
      : null,
    createElement('textarea', {
      className: 'war-cd-answer war-bcard-input', rows: 2, placeholder: bc.clarifyNotePh, value: note,
      onChange: e => { setNoteBoth(String(e.target.value ?? '')) },
      // B3 同律：Enter 发答复、Shift 换行。
      onKeyDown: e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !e.nativeEvent.isComposing) { e.preventDefault(); sendAnswer() }
      },
    }),
    createElement('div', { className: 'war-bcard-actions' },
      createElement('button', { className: 'war-btn primary', type: 'button', disabled: busy || !sendable, title: sendable ? undefined : fp.clarifyGateHint, 'data-bridge-act': 'answer', onClick: sendAnswer }, busy ? bc.actionBusy : createElement(Fragment, null, fp.answerBtn, kbdEnter()))),
    // D38.2 复评 A 席 P3：闸住原因内联常显（教学只在 title=悬停才可见，第一眼不达）。
    !sendable && !busy ? createElement('p', { className: 'war-bcard-hint', 'data-bridge-gatehint': '1' }, fp.clarifyGateHint) : null,
  )
}

/** 任务书签发卡（D24 签发权绝对化在聊天内的对位物）：五项可编辑+附言。 */
function SignCard(props: CardProps & { cmd: BoardCommand }): ReactNode {
  const { item, cmd, busy, act } = props
  const bc = activeCopy().bridge
  const fp = activeCopy().focusPage
  const src = cmd.brief ?? { goal: '', background: '', acceptance: '', nonGoals: '', deliverables: '' }
  const saved = draftStore.cards[item.refId]
  const [five, setFive] = useState(() => saved?.five !== undefined
    ? { goal: saved.five.goal ?? src.goal, background: saved.five.background ?? src.background, acceptance: saved.five.acceptance ?? src.acceptance, nonGoals: saved.five.nonGoals ?? src.nonGoals, deliverables: saved.five.deliverables ?? src.deliverables }
    : { goal: src.goal, background: src.background, acceptance: src.acceptance, nonGoals: src.nonGoals, deliverables: src.deliverables })
  const [note, setNote] = useState(() => saved?.note ?? '')
  const setFiveBoth = (next: typeof five): void => {
    setFive(next)
    const slot = draftStore.cards[item.refId] ?? {}
    slot.five = { ...next }
    draftStore.cards[item.refId] = slot
  }
  const setNoteBoth = (v: string): void => {
    setNote(v)
    const slot = draftStore.cards[item.refId] ?? {}
    slot.note = v
    draftStore.cards[item.refId] = slot
  }
  const complete = five.goal.trim() !== '' && five.background.trim() !== '' && five.acceptance.trim() !== '' && five.nonGoals.trim() !== '' && five.deliverables.trim() !== ''
  const decide = (decision: 'approve' | 'reject'): void => {
    if (busy) return
    if (decision === 'reject' && note.trim() === '') return
    act(item.refId, () => decidePlan(item.refId, decision, note.trim() === '' ? undefined : note.trim(), decision === 'approve' ? five : undefined))
  }
  const fields: Array<[keyof typeof five, string]> = [
    ['goal', fp.briefGoal], ['background', fp.briefBackground], ['acceptance', fp.briefAcceptance], ['nonGoals', fp.briefNonGoals], ['deliverables', fp.briefDeliverables],
  ]
  return createElement('div', { className: 'war-bcard', 'data-bridge-card': 'sign' },
    cardHead(bc.cardSign, item.title, item.refId),
    ...fields.map(([k, label]) => createElement('label', { key: k, className: 'war-bcard-field' },
      createElement('span', { className: 'war-bcard-flabel' }, label),
      createElement('textarea', {
        className: 'war-bcard-input', rows: k === 'goal' || k === 'acceptance' ? 2 : 3, value: five[k],
        onChange: e => { setFiveBoth({ ...five, [k]: String(e.target.value ?? '') }) },
      }))),
    createElement('textarea', { className: 'war-bcard-input war-bcard-note', rows: 2, placeholder: fp.signNotePh, value: note, onChange: e => { setNoteBoth(String(e.target.value ?? '')) } }),
    createElement('div', { className: 'war-bcard-actions' },
      createElement('button', { className: 'war-btn primary', type: 'button', disabled: busy || !complete, 'data-bridge-act': 'sign', title: fp.signEditableNote, onClick: () => { decide('approve') } }, busy ? bc.actionBusy : createElement(Fragment, null, fp.signBtn, kbdEnter())),
      createElement('button', { className: 'war-btn war-btn-warn', type: 'button', disabled: busy || note.trim() === '', 'data-bridge-act': 'redraft', onClick: () => { decide('reject') } }, fp.redraftBtn)),
  )
}

/** 验收卡：证据摘要（战报节选+机械核对）+ 验收/打回——定夺归舰长（红线①）。
 *  D29 critique P1：打回必附言（与签发卡驳回纪律对齐）——空理由的打回令会让
 *  外勤小队拿着一句悬空冒号重做同样的错。 */
function ReviewCard(props: CardProps & { task: BoardTask }): ReactNode {
  const { item, task, busy, act } = props
  const bc = activeCopy().bridge
  const fp = activeCopy().focusPage
  const last = task.reports.length > 0 ? task.reports[task.reports.length - 1] : null
  const ev = last?.evidence ?? null
  const checks = ev?.checks ?? []
  const passed = checks.filter(c => c.passed).length
  const [knockNote, setKnockNote] = useState(() => draftStore.cards[item.refId]?.note ?? '')
  const [confirming, setConfirming] = useState(false)
  const setKnockNoteBoth = (v: string): void => {
    setKnockNote(v)
    const slot = draftStore.cards[item.refId] ?? {}
    slot.note = v
    draftStore.cards[item.refId] = slot
  }
  // D29 critique：全站权限最高的按钮（终局定夺不可逆）不再裸单击——两步确认，
  // 5s 不续击自动回落；两击间隔 <800ms 视为手抖连击不认（防误触双击直达终局）。
  const confirmTimer = useRef<number | null>(null)
  const armedAt = useRef(0)
  useEffect(() => () => { if (confirmTimer.current !== null) clearTimeout(confirmTimer.current) }, [])
  const accept = (): void => {
    if (busy) return
    if (!confirming) {
      setConfirming(true)
      armedAt.current = Date.now()
      confirmTimer.current = window.setTimeout(() => { setConfirming(false); confirmTimer.current = null }, 5000)
      return
    }
    if (Date.now() - armedAt.current < 800) return
    if (confirmTimer.current !== null) { clearTimeout(confirmTimer.current); confirmTimer.current = null }
    act(item.refId, () => closeTask(item.refId, '通过（舰桥频道一键验收）'))
  }
  const knock = (): void => {
    const reason = knockNote.trim()
    if (busy || reason === '') return
    act(item.refId, async () => {
      const out = await createCommand(`${activeCopy().taskCard.rejectTemplate(item.refId)}${reason}`)
      const cmdId = out.ok === true && out.commandId !== undefined ? out.commandId : null
      return closeTask(item.refId, cmdId !== null ? `打回——续接令 ${cmdId}` : '打回——舰桥频道')
    })
  }
  return createElement('div', { className: 'war-bcard', 'data-bridge-card': 'review' },
    cardHead(bc.cardReview, item.title, item.refId),
    last !== null
      ? createElement('div', { className: 'war-bcard-body' }, reportBody(last.text.slice(0, 600)))
      : createElement('p', { className: 'war-bcard-hint' }, fp.historyEmpty),
    createElement('div', { className: 'war-bcard-evi' },
      `${checks.length > 0 ? bc.checksPass(passed, checks.length) : bc.checksNone}${ev?.tests !== undefined ? ` · ${bc.testsExit(ev.tests.exitCode)}` : ''}${task.deliverables.length > 0 ? ` · ${bc.deliverables(task.deliverables.length)}` : ''}`),
    createElement('textarea', { className: 'war-bcard-input war-bcard-note', rows: 2, placeholder: bc.knockNotePh, value: knockNote, 'data-bridge-knock-note': '1', onChange: e => { setKnockNoteBoth(String(e.target.value ?? '')) } }),
    createElement('div', { className: 'war-bcard-actions' },
      createElement('button', { className: `war-btn${confirming ? ' war-btn-warn' : ' primary'}`, type: 'button', disabled: busy, 'data-bridge-act': 'accept', title: confirming ? fp.acceptConfirm : fp.acceptTitle, onClick: accept }, busy ? bc.actionBusy : confirming ? fp.acceptConfirm : createElement(Fragment, null, fp.acceptBtn, kbdEnter())),
      createElement('button', { className: 'war-btn war-btn-warn', type: 'button', disabled: busy || knockNote.trim() === '', 'data-bridge-act': 'knock', onClick: knock }, bc.knockBtn)),
  )
}

/** 重试卡：失败任务一键下重试令（打回播种同款——续接令自动定性旧账）。 */
function RetryCard(props: CardProps & { task: BoardTask }): ReactNode {
  const { item, task, busy, act } = props
  const bc = activeCopy().bridge
  const retry = (): void => {
    if (busy) return
    act(item.refId, async () => {
      const out = await createCommand(activeCopy().taskCard.retryTemplate(item.refId))
      const cmdId = out.ok === true && out.commandId !== undefined ? out.commandId : null
      return closeTask(item.refId, cmdId !== null ? `重试——续接令 ${cmdId}` : '重试——舰桥频道')
    })
  }
  return createElement('div', { className: 'war-bcard', 'data-bridge-card': 'retry' },
    cardHead(bc.cardRetry, item.title, item.refId),
    task.lastError !== null && task.lastError !== ''
      ? createElement('p', { className: 'war-bcard-hint' }, task.lastError)
      : null,
    createElement('div', { className: 'war-bcard-actions' },
      createElement('button', { className: 'war-btn primary', type: 'button', disabled: busy, 'data-bridge-act': 'retry', onClick: retry }, busy ? bc.actionBusy : createElement(Fragment, null, bc.retryBtn, kbdEnter()))),
  )
}

// ---------- 聊天面 ----------

/** 舰桥频道聊天面。onOpenBoard=点穿回调（壳层切视图并带聚焦页 hash）。 */
/** fs=D38.1 字号滑杆值（浮窗壳热跟随）——桥面根是 .war-root（类默认 --war-fs:1
 *  会掐断面板内联值的继承），与板根同构用内联压类默认。 */
export function BridgePane(props: { onOpenBoard?: (commandId?: string) => void; fs?: number }): ReactNode {
  const { onOpenBoard, fs } = props
  const { data } = useWar()
  const { messages, error, live, liveReasoning, liveTools } = useBridge()
  useSyncExternalStore(subscribeSkin, skinId)
  useSyncExternalStore(subscribeLang, langId)
  const bc = activeCopy().bridge
  // 收件箱 memo 化（2026-12 性能刀）：collectInbox 每渲染新数组身份会喂得
  // 坞测量 effect（deps [inbox]）每帧拆装 ResizeObserver。memo 在 data 帧
  // 内稳定——拆装只随 SSE 数据帧走（15s 节拍），不随键入/浮层重渲染走。
  const inbox = useMemo(() => collectInbox(data?.commands ?? [], data?.tasks ?? []), [data])
  const commands = data?.commands ?? []
  const tasks = data?.tasks ?? []
  // D27 代理舰长席在役判定：bridge 面缺席（旗 OFF 面）不出现在本组件；显式
  // proxy:false=降级态（输入停用+诚实文案——战报与决策卡照常，只没了对话者）。
  const proxyAway = data?.bridge?.enabled === true && data.bridge.proxy === false
  // 任务 → 源命令（战报/验收卡点穿聚焦页用）。
  const lineageOf = (taskId: string): BoardCommand | null => commands.find(c => c.taskId === taskId) ?? null
  const [input, setInput] = useState(() => draftStore.input)
  // D33 段2：未读分隔锚——离页落的 warroom-last-seen（挂载时读一次，会话内不漂）。
  const lastSeenTs = useRef<string>('')
  if (lastSeenTs.current === '') {
    try { lastSeenTs.current = localStorage.getItem('warroom-last-seen') ?? '' } catch { /* 隐私模式 */ }
  }
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [sendNote, setSendNote] = useState('')
  const [busyRef, setBusyRef] = useState<string | null>(null)
  const [actionNote, setActionNote] = useState<string | null>(null)
  const [awayFromBottom, setAwayFromBottom] = useState(false)
  const msgsRef = useRef<HTMLDivElement | null>(null)
  // D37 loop 运行视图（思考档芯条+上下文占用环的数据源）：挂载拉一次+20s 兜底
  // 轮询+每轮入账（消息数变化）即刷——占用表跟着真实组包走。
  const [loopView, setLoopView] = useState<LoopView | null>(null)
  const [ctxOpen, setCtxOpen] = useState(false)
  // D38.2 批判复评（双席同扣分点）：键位总览弹层——聚合浮窗真键位（教学散点
  // 各处都有，汇总面此前缺位）。
  const [keysOpen, setKeysOpen] = useState(false)
  // D38.3 批判残余收口：舰长撤回（两步确认——首点臂起，再点真撤）+ 决策卡坞
  // 折叠记忆位（折叠是舰长注意力的意愿表达，新卡到来只变计数不打断）。
  const [recallArmTs, setRecallArmTs] = useState<string | null>(null)
  const [dockCollapsed, setDockCollapsed] = useState(() => { try { return localStorage.getItem('warroom-bridge-dock-collapsed') === '1' } catch { return false } })
  const [effortBusy, setEffortBusy] = useState(false)
  // D38.3 弹层入 Esc 分层链+点外即收：keys/ctx 开着时 Esc 只收弹层（window
  // 捕获段先于浮窗级 Esc 处理并拦截传播），点弹层外同样收起。
  useEffect(() => {
    if (!keysOpen && !ctxOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      setKeysOpen(false)
      setCtxOpen(false)
      e.stopPropagation()
      e.preventDefault()
    }
    const onPointer = (e: PointerEvent): void => {
      // 纯读弹层（无内部交互件）：点开关本体之外任何处即收——否则盖住
      // composer 输入面时点击被面板吞掉，输入被永久挡路（目检实抓）。
      const t = e.target
      if (t instanceof Element && t.closest('[data-bridge-keys], [data-bridge-ctx]')) return
      setKeysOpen(false)
      setCtxOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointer, true)
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('pointerdown', onPointer, true) }
  }, [keysOpen, ctxOpen])
  const refreshLoop = (): void => { void fetchLoopView().then(v => { if (v !== null) setLoopView(v) }) }
  useEffect(() => {
    refreshLoop()
    const t = setInterval(refreshLoop, 20_000)
    return () => { clearInterval(t) }
  }, [])
  useEffect(() => { refreshLoop(); setCtxOpen(false) }, [messages === null ? 0 : messages.length])
  // P1 修（D33 critique A）：决策坞截断可见性——可下滚时底部渐隐提示（默认态
  // 半行字不再读作渲染故障）。挂载/收件箱变化时量一次，滚动中跟量。
  const dockRef = useRef<HTMLDivElement | null>(null)
  const [dockMore, setDockMore] = useState(false)
  useEffect(() => {
    const el = dockRef.current
    if (el === null) return
    // 测量挂 ResizeObserver：浮窗 resize 改变坞高时渐隐提示跟着真实（终评 P2：
    // 只在 inbox 变化量测，resize 后提示态失真）。harness 无 RO 时退化为一次性测量。
    const measure = (): void => setDockMore(el.scrollTop + el.clientHeight < el.scrollHeight - 2)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [inbox])
  // D29 critique P1：阅读位置保护——只在已近底时跟随新消息；往上翻历史不再被
  // 15s 轮询拽回底部。发送后强制回底（自己的消息自己看得见）。
  const nearBottomRef = useRef(true)
  useEffect(() => {
    const el = msgsRef.current
    if (el !== null && nearBottomRef.current) el.scrollTop = el.scrollHeight
  }, [messages, live])
  // D29 critique：成功提示照旧自清；**失败提示常驻**——「操作失败」与「已发送」
  // 同寿 6 秒的话，慢读者看到的是「什么都没发生」。失败只在下一次动作时清。
  useEffect(() => {
    if (sendNote === '') return
    const t = setTimeout(() => { setSendNote('') }, 6000)
    return () => { clearTimeout(t) }
  }, [sendNote])

  /** 卡内动作统一出口：忙碌守卫+失败出声（常驻至下次动作）+双 store 刷新。 */
  const act = (refId: string, fn: () => Promise<{ ok: boolean }>): void => {
    if (busyRef !== null) return
    setBusyRef(refId)
    setActionNote(null)
    void fn().then(ok => {
      setBusyRef(null)
      setActionNote(ok ? null : bc.actionFail)
      if (ok) { warBoardStore.refresh(); bridgeStore.refresh() }
    })
  }

  const send = async (): Promise<void> => {
    const text = input.trim()
    if (text === '' || sending) return
    setSending(true)
    setSendNote('')
    setActionNote(null)
    const out = await sendBridgeMessage(text)
    setSending(false)
    if (out.ok) {
      draftStore.input = ''
      setInput('')
      nearBottomRef.current = true
      setSendNote(bc.sentNote)
      bridgeStore.refresh()
      refreshLoop()
    } else setActionNote(out.error ?? bc.actionFail)
  }

  // D38.3 舰长撤回：两步确认（首点臂起 4s 自动松臂防误触，再点真撤）——
  // append-only 墓碑入账，板上显「已撤回」；失败走 composer 状态单槽诚实出声。
  const recallMessage = (ts: string): void => {
    void recallBridgeMessage(ts).then(out => {
      setRecallArmTs(null)
      if (out.ok) bridgeStore.refresh()
      else setSendNote(out.error ?? bc.actionFail)
    })
  }
  const recallClick = (ts: string): void => {
    if (recallArmTs === ts) { recallMessage(ts); return }
    setRecallArmTs(ts)
    setTimeout(() => { setRecallArmTs(cur => cur === ts ? null : cur) }, 4000)
  }

  // ---------- D37 工具条三件（思考档芯条/上下文占用环/停止钮的数据与动作） ----------
  const effortLabelOf = (e: '' | 'fast' | 'deep'): string => e === '' ? bc.effortAuto : e === 'fast' ? bc.effortFast : bc.effortDeep
  const liveActive = live !== '' || liveReasoning !== '' || liveTools.length > 0
  const stopLoop = (): void => {
    // D38 批判 P1 修：stopped=false（无在途 loop 轮——CLI 席在跑/kick 未开跑）
    // 诚实回执不弹假战报；停止钮恒有出路语义。
    void abortLoop().then(stopped => { setSendNote(stopped ? bc.stoppedNote : bc.stopIdleNote) })
  }
  // D38 批判 P1 修（卡死轮黑洞）：末条是舰长发言=一轮待答——同位给停止出口，
  // 不再只认 SSE 流帧（loop 未开跑/CLI 席在途时打字点无停止=信任流失）。
  const roundPending = messages !== null && messages.length > 0 && messages[messages.length - 1]!.kind === 'user'
  // D38 composer 状态单槽：四类提示互斥换内容（离线>操作失败>停用>已发送——
  // 旧五层纵叠抖动终局）；error=true 时槽元素携带 data-bridge-offline。
  const statusNote: { kind: 'err' | 'info' | 'ok'; text: string; error?: boolean } | null =
    error !== null ? { kind: 'err', text: bc.offlineBanner, error: true }
      : actionNote !== null ? { kind: 'err', text: actionNote }
      : proxyAway ? { kind: 'info', text: bc.proxyAway }
      : sendNote !== '' ? { kind: 'ok', text: sendNote }
      : null
  const cycleEffort = (): void => {
    if (loopView === null || effortBusy) return
    const next: '' | 'fast' | 'deep' = loopView.effort === '' ? 'fast' : loopView.effort === 'fast' ? 'deep' : ''
    setEffortBusy(true)
    void saveLoopEffort(next).then(ok => {
      setEffortBusy(false)
      if (ok) setLoopView({ ...loopView, effort: next })
      else setActionNote(bc.actionFail)
    })
  }
  const tkFmt = (n: number): string => n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
  const durFmt = (ms: number): string => ms >= 10_000 ? String(Math.round(ms / 1000)) : (ms / 1000).toFixed(1)

  const openFocusBtn = (commandId: string, key: string): ReactNode =>
    createElement('button', { key, className: 'war-btn war-bref', type: 'button', onClick: () => { onOpenBoard?.(commandId) } }, bc.openFocus)
  const msgRow = (m: BridgeChatMessage, i: number): ReactNode => {
    const role = m.kind === 'user' ? bc.roleYou : m.kind === 'agent' ? bc.roleManager : bc.roleSystem
    const refs: ReactNode[] = []
    if (onOpenBoard !== undefined) {
      const cmdId = m.refs?.commandId ?? (m.commandRefs !== undefined && m.commandRefs.length > 0 ? m.commandRefs[0] : undefined)
      if (cmdId !== undefined) refs.push(openFocusBtn(cmdId, 'ref-cmd'))
      const taskId = m.refs?.taskId
      if (taskId !== undefined && m.refs?.commandId === undefined) {
        const owner = lineageOf(taskId)
        if (owner !== null) refs.push(openFocusBtn(owner.commandId, 'ref-task'))
      }
    }
    // D37 消息 meta 行：agent 终答带回合计量（模型·思考档·耗时·tokens——
    // 随账 meta 的诚实呈现；无 meta 的老消息/CLI 席回话零变化）。
    // D38 降噪：自动档不显示档位段；faint 小字由样式层承担。
    const metaSuffix = m.kind === 'agent' && m.meta !== undefined
      ? ` · ${m.meta.model}`
        + (m.meta.effort === 'fast' ? ` · ${bc.effortFast}` : m.meta.effort === 'deep' ? ` · ${bc.effortDeep}` : '')
        + ` · ${durFmt(m.meta.elapsedMs)}s`
        + (m.meta.promptTokens !== undefined || m.meta.completionTokens !== undefined ? ` · ↑${tkFmt(m.meta.promptTokens ?? 0)} ↓${tkFmt(m.meta.completionTokens ?? 0)}` : '')
      : ''
    if (m.kind === 'system') {
      return createElement('div', { key: i, className: `war-bmsg war-bmsg-system war-bnotice-${m.noticeKind ?? 'info'}`, 'data-bridge-notice': m.noticeKind ?? 'info' },
        createElement('div', { className: 'war-bmsg-meta' }, `${role} · ${hhmm(m.ts)}`),
        createElement('div', { className: 'war-bmsg-body' }, m.text),
        refs.length > 0 ? createElement('div', { className: 'war-bmsg-refs' }, ...refs) : null,
      )
    }
    // D38.3 撤回态：舰长话轮被撤——内容不渲染（账本原行留审计），显已撤回药丸。
    if (m.kind === 'user' && m.recalled === true) {
      return createElement('div', { key: i, className: 'war-bmsg war-bmsg-user war-bmsg-recalled', 'data-bridge-recalled': '1' },
        createElement('div', { className: 'war-bmsg-meta' }, `${role} · ${hhmm(m.ts)}`),
        createElement('div', { className: 'war-bmsg-recalled-pill', title: bc.recallHint }, bc.recalledLabel),
      )
    }
    return createElement('div', { key: i, className: `war-bmsg war-bmsg-${m.kind}` },
      createElement('div', { className: 'war-bmsg-meta' }, `${role} · ${hhmm(m.ts)}${metaSuffix}`),
      m.kind === 'agent'
        ? createElement('div', { className: 'war-bmsg-body' }, reportBody(m.text))
        : createElement('div', { className: 'war-bmsg-body war-bmsg-plain' }, m.text),
      // D38.3 撤回出口（仅自己的话轮、悬停显形）：两步确认防误触。
      m.kind === 'user'
        ? createElement('button', {
            className: `war-btn war-bmsg-recall${recallArmTs === m.ts ? ' arm' : ''}`, type: 'button', 'data-bridge-recall': String(i),
            title: bc.recallHint,
            onClick: () => { recallClick(m.ts) },
          }, recallArmTs === m.ts ? bc.recallConfirm : bc.recallBtn)
        : null,
      m.kind === 'agent'
        ? createElement('button', {
            className: 'war-btn war-bmsg-copy', type: 'button', 'data-bridge-copy': String(i),
            onClick: () => {
              // P2 修（D33 critique 复评）：复制失败诚实回执——不再无条件报「已复制」。
              const done = (): void => { setCopiedId(String(i)); setTimeout(() => { setCopiedId(null) }, 1500) }
              const fail = (): void => { setCopiedId(`fail-${i}`); setTimeout(() => { setCopiedId(null) }, 2600) }
              const p = navigator.clipboard?.writeText(m.text)
              if (p === undefined) { fail(); return }
              void p.then(done, fail)
            },
          }, copiedId === String(i) ? bc.copiedNote : copiedId === `fail-${i}` ? bc.copyFailNote : bc.copyBtn)
        : null,
      m.kind === 'agent' && m.commandRefs !== undefined && m.commandRefs.length > 0 && onOpenBoard !== undefined
        ? createElement('div', { className: 'war-bmsg-refs' },
            createElement('span', { className: 'war-bmsg-chips' }, ...m.commandRefs.map((c, j) => openFocusBtn(c, `c-${j}`))))
        : null,
      // D28 图景附件：已对账图页（沙箱 iframe，sandbox=''禁一切脚本+API——服务端
      // CSP 再关一道；零脚本单文件，新窗可开全图）。
      m.kind === 'agent' && m.artifact !== undefined
        ? createElement('div', { className: 'war-bmsg-scenewrap', 'data-bridge-scene': m.artifact.id },
            createElement('div', { className: 'war-bmsg-scenehead' },
              createElement('span', { className: 'war-bmsg-scenetag' }, bc.sceneCaption(m.artifact.title)),
              createElement('a', { href: `/warroom/api/artifact/${m.artifact.id}`, target: '_blank', rel: 'noreferrer', className: 'war-bref' }, bc.sceneOpen)),
            createElement('iframe', {
              src: `/warroom/api/artifact/${m.artifact.id}`, title: m.artifact.title,
              sandbox: '', loading: 'lazy', className: 'war-bmsg-scene',
            }))
        : null,
    )
  }

  const dockCard = (item: InboxItem): ReactNode => {
    const cardProps: CardProps = { item, busy: busyRef !== null, act, onOpenBoard }
    if (item.kind === 'clarify' || item.kind === 'plan') {
      const cmd = commands.find(c => c.commandId === item.refId)
      if (cmd === undefined) return null
      return item.kind === 'clarify' ? createElement(ClarifyCard, { key: item.refId, ...cardProps, cmd }) : createElement(SignCard, { key: item.refId, ...cardProps, cmd })
    }
    const task = tasks.find(t => t.taskId === item.refId)
    if (task === undefined) return null
    return item.kind === 'review' ? createElement(ReviewCard, { key: item.refId, ...cardProps, task }) : createElement(RetryCard, { key: item.refId, ...cardProps, task })
  }

  // P1 修（D33 critique A 五轮）：回底浮钮的 --war-dock-h 只在板子树赋值，浮窗内
  // 回落 0px=按钮压在输入带/发送钮上截走点击——实测「决策坞+提示条+输入区」
  // 总高写入本子树变量（按钮浮在消息区，须让开整个底栈）。
  const bridgeRootRef = useRef<HTMLDivElement | null>(null)
  const inputBandRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const root = bridgeRootRef.current
    const band = inputBandRef.current
    const dock = dockRef.current
    if (root === null || band === null) return
    const apply = (): void => { root.style.setProperty('--war-dock-h', `${(dock?.offsetHeight ?? 0) + band.offsetHeight}px`) }
    apply()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(apply)
    ro.observe(band)
    if (dock !== null) ro.observe(dock)
    return () => ro.disconnect()
  }, [error, sendNote, actionNote, proxyAway, inbox, dockMore])
  return createElement('div', { className: 'war-root war-bridge', 'data-bridge': '1', ref: bridgeRootRef, style: { '--war-fs': String(fs ?? 1) } as CSSProperties },
    // 头部（标题/格言/关闭）归壳层抽屉（client-standalone war-tg-head）——
    // 本组件只管消息流+决策坞+输入面（2026-10-21 悬浮球改版：三态加速器退役）。
    createElement('div', {
      className: 'war-bridge-msgs', ref: msgsRef, 'data-bridge-msgs': '1', 'aria-live': 'polite',
      onScroll: () => {
        const el = msgsRef.current
        if (el !== null) {
          nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120
          setAwayFromBottom(!nearBottomRef.current)
        }
      },
    },
    // D33 段2（lookatstudy ChevronDown 同形）：非近底时回底浮钮。
    awayFromBottom
      ? createElement('button', {
          className: 'war-btn war-jump-bottom', type: 'button', 'aria-label': bc.jumpBottom, 'data-bridge-jump': '1',
          onClick: () => {
            const el = msgsRef.current
            if (el !== null) { nearBottomRef.current = true; setAwayFromBottom(false); el.scrollTop = el.scrollHeight }
          },
        }, '▼')
      : null,
      error !== null && messages === null ? createElement('p', { className: 'war-bridge-err' }, bc.loadFail) : null,
      messages !== null && messages.length === 0
        ? createElement('p', { className: 'war-bridge-welcome' }, bc.welcome,
            createElement('span', { className: 'war-bridge-welcome-motto' }, bc.motto))
        : null,
      // D29 语调刀：跨日分隔条——HH:MM 时间戳不孤读，隔天回看有锚。
      // D33 段2：未读分隔——lastSeen 之后首条消息前插锚（lookatstudy 增量锚同义）。
      ...(() => {
        const out: ReactNode[] = []
        let lastDay = ''
        let newMarked = false
        let i = 0
        for (const m of messages ?? []) {
          if (!newMarked && lastSeenTs.current !== '' && m.ts > lastSeenTs.current && (m.kind === 'agent' || m.kind === 'system')) {
            out.push(createElement('div', { key: `new-${m.ts}`, className: 'war-bmsg-new' }, bc.newSince))
            newMarked = true
          }
          const day = m.ts.slice(0, 10)
          if (day !== '' && day !== lastDay) {
            const d = Date.parse(m.ts)
            const dt = Number.isFinite(d) ? new Date(d) : null
            out.push(createElement('div', { key: `day-${m.ts}`, className: 'war-bmsg-day' }, dt !== null ? bc.dayLabel(dt.getMonth() + 1, dt.getDate()) : day))
            lastDay = day
          }
          out.push(msgRow(m, i))
          i++
        }
        return out
      })(),
      // D32 打字机：内置 loop 在途文本逐字上屏（SSE {live} 帧），终答入账后被
      // 真消息顶替；光标呼吸在 CSS（::after）。无在途文本时回落处理中指示。
      // D36 流式详情（lookatstudy/DSH 同形）：思考流（reasoning 浅色区）+工具行
      // 带参数/结果摘要——「正在回话」之外，loop 在想什么、查什么都看得见。
      live !== '' || liveTools.length > 0 || liveReasoning !== ''
        ? createElement('div', { className: 'war-bmsg war-bmsg-agent war-bmsg-live', 'data-bridge-live': '1' },
            createElement('div', { className: 'war-bmsg-meta' }, `${bc.roleManager} · ${loopView !== null && loopView.model !== '' ? `${loopView.model} · ` : ''}${bc.liveTyping}`),
            liveReasoning !== ''
              ? createElement('details', { className: 'war-bmsg-reasoning', 'data-bridge-reasoning': '1' },
                  // D38.1：恒折叠为一行（此前正文未出时自动展开=满屏思考）——
                  // 摘要行带尾部一行实时预览，展开才显示全部（舰长令/DSH 同法）。
                  createElement('summary', null,
                    createElement('span', { className: 'war-bmsg-reasoning-title' }, bc.thinkingChars(liveReasoning.length)),
                    createElement('span', { className: 'war-bmsg-reasoning-peek' }, reasoningPeek(liveReasoning))),
                  createElement('div', { className: 'war-bmsg-reasoning-body' }, liveReasoning))
              : null,
            liveTools.length > 0
              ? createElement('div', { className: 'war-bmsg-tools', 'data-bridge-tools': '1' },
                  ...liveTools.map((t, j) => createElement('span', {
                    key: `t-${j}`, className: `war-bmsg-tool${t.done ? ' done' : ''}`,
                    title: t.detail ?? '',
                  },
                    `${t.done ? '✓' : '⚙'} ${toolStepLabelOf(t.label)}`,
                    t.detail !== undefined && t.detail !== '' ? createElement('span', { key: 'd', className: 'war-bmsg-tooldetail' }, ` ${t.detail}`) : null)))
              : null,
            live !== '' ? createElement('div', { className: 'war-bmsg-body' }, reportBody(live)) : null)
        : messages !== null && messages.length > 0 && messages[messages.length - 1]!.kind === 'user'
          ? createElement('div', { className: 'war-bmsg war-bmsg-typing', 'data-bridge-typing': '1' },
              createElement('span', { className: 'war-typing-dots', 'aria-hidden': 'true' }, createElement('i', null), createElement('i', null), createElement('i', null)),
              createElement('span', { className: 'war-typing-label' }, bc.processing))
          : null,
    ),
    createElement('div', {
      className: `war-bridge-dock${dockCollapsed ? ' collapsed' : ''}`, 'data-bridge-dock': inbox.length > 0 ? 'pending' : 'empty',
      ref: dockRef,
      onScroll: () => {
        const el = dockRef.current
        if (el !== null) setDockMore(el.scrollTop + el.clientHeight < el.scrollHeight - 2)
      },
    },
      // D38.3 坞折叠：头行即开关（计数随新卡走）；折叠是舰长意愿，新卡不打断。
      createElement('div', { className: 'war-bridge-dockhead' },
        createElement('button', {
          type: 'button', className: 'war-btn war-bridge-docktoggle', 'data-bridge-docktoggle': '1', 'aria-expanded': !dockCollapsed,
          title: dockCollapsed ? bc.dockExpand : bc.dockCollapse,
          onClick: () => { setDockCollapsed(c => { const n = !c; try { localStorage.setItem('warroom-bridge-dock-collapsed', n ? '1' : '0') } catch { /* 隐私模式 */ } return n }) },
        }, `${dockCollapsed ? '▸' : '▾'} ${bc.dockTitle}${inbox.length > 0 ? ` · ${inbox.length}` : ''}`)),
      inbox.length === 0
        ? createElement('p', { className: 'war-bcard-hint' }, bc.dockEmpty)
        : inbox.map(dockCard),
      dockMore ? createElement('div', { key: 'dock-fade', className: 'war-bridge-dock-fade', 'aria-hidden': 'true', 'data-bridge-dock-fade': '1' }) : null,
    ),
    // P1 修（D33 critique A 六轮）：可下滚提示占独立布局条（坞与输入带之间）——
    // 浮层药丸两轮实评都压可读正文，占位条零重叠且滚到底即消失。
    dockMore ? createElement('div', { className: 'war-bridge-dock-hintbar', 'data-bridge-dock-more': '1', 'aria-hidden': 'true' }, bc.dockMoreHint) : null,
    createElement('div', { className: 'war-bridge-input', ref: inputBandRef },
      // D38 composer 一体卡：状态单槽换内容（互斥呈现，不再纵叠）；composer
      // 卡内=textarea+工具条+圆形 3D 发送/停止钮。
      statusNote !== null
        ? createElement('p', { className: 'war-composer-note', role: statusNote.kind === 'err' ? 'alert' : 'status', 'data-bridge-note': statusNote.kind, ...(statusNote.error === true ? { 'data-bridge-offline': '1' } : {}) }, statusNote.text)
        : null,
      createElement('div', { className: 'war-composer', 'data-bridge-composer': '1' },
        createElement('textarea', {
          className: 'war-bridge-ta', rows: 2, placeholder: proxyAway ? bc.proxyAway : bc.inputPh, value: input, 'data-bridge-input': '1',
          disabled: proxyAway,
          // D38.3：聚焦输入面=要说话了——纯读弹层即收（键盘路径的体面；鼠标
          // 路径由弹层的「开关外按压即收」承担）。
          onFocus: () => { setKeysOpen(false); setCtxOpen(false) },
          onChange: e => {
            const v = String(e.target.value ?? '')
            draftStore.input = v
            setInput(v)
          },
          // B3 修（Telegram 语法）：Enter 直发、Shift+Enter 换行（Ctrl/Cmd+Enter 兼容保留）。
          onKeyDown: e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
          },
        }),
        // D37→D38 工具条入卡底行：思考档芯条+上下文占用环——档位点击循环
        // 切换（POST 即时生效）；占用环点击弹四段明细。
        createElement('div', { className: 'war-bridge-toolbar', 'data-bridge-toolbar': '1' },
        loopView !== null && (loopView.effortSupported ?? false)
          ? createElement('button', {
              type: 'button', className: 'war-btn war-bridge-chip', 'data-bridge-effort': loopView.effort,
              disabled: effortBusy, title: bc.effortLabel, onClick: cycleEffort,
            }, `${bc.effortLabel}·${effortLabelOf(loopView.effort)}`)
          : null,
        loopView?.contextEstimate !== undefined
          ? (() => {
              const est = loopView.contextEstimate!
              const pct = est.contextWindow !== null && est.contextWindow > 0 ? Math.min(100, Math.round(est.total / est.contextWindow * 100)) : null
              const warn = pct !== null && pct >= 85
              const ctxRow = (label: string, value: number): ReactNode => createElement('div', { className: 'war-ctx-row' },
                createElement('span', { className: 'war-ctx-label' }, label),
                createElement('span', { className: 'war-ctx-val' }, `${tkFmt(value)}${est.total > 0 ? ` · ${Math.round(value / est.total * 100)}%` : ''}`))
              return createElement('div', { className: 'war-bridge-ctx' },
                createElement('button', {
                  type: 'button', className: `war-btn war-bridge-chip${warn ? ' warn' : ''}`, 'data-bridge-ctx': pct !== null ? String(pct) : 'na',
                  title: `${bc.ctxTitle} · ${bc.ctxChipHint}`, 'aria-label': bc.ctxTitle, 'aria-expanded': ctxOpen, onClick: () => { setCtxOpen(o => !o) },
                },
                  createElement('svg', { viewBox: '0 0 16 16', width: 13, height: 13, 'aria-hidden': 'true', className: 'war-ctx-ring' },
                    createElement('circle', { cx: 8, cy: 8, r: 6, className: 'war-ctx-ring-bg', strokeWidth: 2.5, fill: 'none' }),
                    createElement('circle', {
                      cx: 8, cy: 8, r: 6, className: `war-ctx-ring-fg${warn ? ' warn' : ''}`, strokeWidth: 2.5, fill: 'none',
                      strokeDasharray: `${((pct ?? 0) / 100) * 37.7} 37.7`, transform: 'rotate(-90 8 8)',
                    })),
                  pct !== null ? `${pct}%` : tkFmt(est.total)),
                ctxOpen
                  ? createElement('div', { className: 'war-ctx-panel', 'data-bridge-ctxpanel': '1' },
                      createElement('div', { className: 'war-ctx-panel-title' }, bc.ctxTitle),
                      ctxRow(bc.ctxTeaching, est.teaching),
                      ctxRow(bc.ctxHistory, est.history),
                      ctxRow(bc.ctxLedger, est.ledger),
                      ctxRow(bc.ctxPending, est.pending),
                      createElement('div', { className: 'war-ctx-panel-total' },
                        est.contextWindow !== null && est.contextWindow > 0
                          ? bc.ctxTotal(tkFmt(est.total), tkFmt(est.contextWindow))
                          : `${tkFmt(est.total)} · ${bc.ctxUnknown}`))
                  : null)
            })()
          : null,
          createElement('span', { className: 'war-bridge-toolspring', 'aria-hidden': 'true' }),
          // D38.2 键位总览：? 芯片弹层（ctx-panel 同法 toggle），行内 kbd 芯片
          // 只列真键位。
          createElement('span', { className: 'war-bridge-keyshelp' },
            createElement('button', {
              type: 'button', className: 'war-btn war-bridge-chip', 'data-bridge-keys': '1',
              title: bc.keysTitle, 'aria-label': bc.keysTitle, 'aria-expanded': keysOpen, onClick: () => { setKeysOpen(o => !o) },
            }, '?'),
            keysOpen
              ? createElement('div', { className: 'war-keys-panel', 'data-bridge-keyspanel': '1' },
                  createElement('div', { className: 'war-ctx-panel-title' }, bc.keysTitle),
                  createElement('div', { className: 'war-keys-row' }, createElement('span', { className: 'war-kbd' }, '⏎'), bc.keysSend),
                  createElement('div', { className: 'war-keys-row' }, createElement('span', { className: 'war-kbd' }, 'Esc'), bc.keysEsc),
                  createElement('div', { className: 'war-keys-row' }, createElement('span', { className: 'war-kbd' }, 'Tab→⏎'), bc.keysCard),
                  createElement('div', { className: 'war-keys-row' }, createElement('span', { className: 'war-kbd' }, bc.kbdDblClick), bc.keysBall))
              : null),
          // D38.2 kbd 芯片（Raycast 同法）：真键位教学——Enter 直发/Shift+Enter 换行。
          createElement('span', { className: 'war-kbd', title: bc.kbdEnterTitle }, '⏎'),
          // D37→D38 停止钮：在途流（思考/正文/工具任一有流量）或待答轮（末条
          // 是舰长发言）时同位变停止——掐在途轮不降级；无在途=诚实回执。
          liveActive || roundPending
            ? createElement('button', { className: 'war-bridge-stop', type: 'button', 'aria-label': bc.stopBtn, title: bc.stopBtn, 'data-bridge-stop': '1', onClick: stopLoop }, '■')
            : createElement('button', { className: 'war-bridge-send', type: 'button', 'aria-label': sending ? bc.sending : bc.send, disabled: proxyAway || sending || input.trim() === '', 'data-bridge-send': '1', onClick: () => { void send() } }, '↑')),
      ),
    ),
  )
}
