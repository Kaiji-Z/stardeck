/**
 * B1-件① 宿主侧提示词单一资产源。此前征召令/转达/征召简报的模板正文散在
 * relay.ts 与 index.ts 的字面量里（无单一源、无版本、改词无门禁）——本模块
 * 收拢全部「发往 LLM 会话的文本模板」，配 tests/prompts-snapshot.test.ts 快照
 * 门：任何改词必须显式更新快照才能过 verify（改提示词=高风险变更，与代码同级
 * 回归；GLM 网关可用时另跑 verify:eval 监督层）。
 *
 * 出口协议段（war_claim 令牌 / war_submit 证据 / war_fail / KillCredit）是不可
 * 裁剪内容——快照测试单独点名断言，任何「瘦身」动了即 FAIL。
 * persona.ts / skill.ts / chain-note.ts 仍是各自资产模块（本就单一源），经本
 * 模块汇出供一处取用。
 * @module dsh-plugin-warroom/prompts
 */

import { featureEnabled, type FeatureFlags } from './flags.ts'
import type { Directive } from './directives.ts'
import { bountyDraftingSkillContent } from './skill.ts'
import { commanderPersonaText, conscriptBriefing } from './persona.ts'

export { staffPersonaText, proxyCaptainPersonaText, commanderPersonaText, conscriptBriefing, troopReportDiscipline, troopBriefing, mailboxDiscipline, schedulerDiscipline, warKickoffPrompt, wakeCommanderPrompt, commanderReportHint, planApprovedNotice, planRejectedNotice } from './persona.ts'
export { bountyDraftingSkillContent, bountyDraftingSkill, BOUNTY_DRAFTING_SKILL_NAME } from './skill.ts'
export { buildChainNote, buildCommanderChainBrief, pivotChainSlice } from './chain-note.ts'

/**
 * The relay text delivered into the staff conversation for one command.
 * Pure — the drafting instructions ride the text because the persona layer
 * alone doesn't know the board's command flow. V5-R2: with the staff-triage
 * flag the triage discipline rides the text too (flag off = byte-identical).
 */
export function relayPromptFor(directive: Directive, flags?: FeatureFlags): string {
  const base = `【命令区】新命令 ${directive.id}
${directive.text}

大副：这是舰长从舰桥命令区下达的命令。按 warroom-bounty-drafting（任务令起草法）处理：
- 听懂意图；需要澄清就用提问卡片问舰长——舰长看到命令卡亮起后会点进本会话来回答。
- 能定案就呈任务书，经舰长批准后 war_publish 发布，务必携带参数 commandId=${directive.id}（发布后命令卡自动标记「已批准」并链接到任务）。
- 发布前按起草法定好工作区路由（舰长点名 > 最近用过 > 当前打开 > 决策卡让舰长选项目名）；全新无归属项目用 @new:<名字> 新开副本。
- 确实无法成案（舰长放弃/无法澄清）就 war_abandon_command 说明原因。
- 发布任务书时把战报纪律写进验收区（外勤交卷照此写 report，舰长在板上一眼读到答案）：「战报=给舰长的最终答复：首句直接回答任务的问题，关键发现列点，产物逐一给相对路径，不复述执行过程」。`
  if (flags === undefined || !featureEnabled(flags, 'staff-triage')) return base
  // D24 两档制（staff-plan 旗）：呈批件=任务书本身——L1 分诊后成任务书块即
  // 停轮，系统代呈舰长签发（舰长可逐项修改），签发后另开发布轮；war_publish
  // 硬门在工具侧拦未签发发布。旗关时维持 R2 的现行呈批（完整任务书经舰长批准）。
  const planDiscipline = featureEnabled(flags, 'staff-plan')
    ? `- L1 复杂或高风险（不可逆删除、删改共享或系统文件、大范围重构）：按起草法成任务书（commandId=${directive.id}；最终答复末尾输出【任务书】块，五项齐）后本轮即办结——不要 war_plan、不要 war_publish；系统会把任务书呈舰长签发（舰长可逐项修改定稿），签发后另开一轮叫你发布。`
    : `- L1 复杂：走现行呈批——完整任务书经舰长批准后 war_publish。`
  // V5-R4（坑2 正解）：apiProxy 会话看不到编程注册技能——起草法全文内嵌
  // 提示词（单一事实源：与 skill.ts 同一函数）。板摘要注入在 relayPending
  // _Commands 侧拼（staff-wake 旗）——本函数保持纯。
  const craft = bountyDraftingSkillContent()
  // V6 命令拆解（staff-decompose 旗）：大命令拆链纪律——呈批复用计划卡，
  // 成链发布落顺序 deps + 链级同一工作区。
  const decomposeDiscipline = featureEnabled(flags, 'staff-decompose')
    ? `\n- 一步做不完的大命令：先勘察，再 war_decompose 呈拆解（commandId=${directive.id}：一页纸总计划 + ≥2 个子任务书，逐个过 lint）；舰长在命令卡上批准后 war_publish_chain 成链发布（子任务同工作区顺序接力），不要再拆成多个独立命令。`
    : ''
  return `${base}

【V5 分诊】接令第一轮先用 war_triage 报档位（commandId=${directive.id}，grade=L0/L1，reason 一句话，confidence 0-1），再按档位走流程：
- L0 简单【默认优先】：轻任务书直发——标题一句话、brief 两三句、验收 ≤3 条可判定项，直接 war_publish（带 commandId），无需舰长批准。
${planDiscipline}${decomposeDiscipline}
- 舰长文本标记优先：命令含「!!直接做」强制 L0、含「??先看方案」强制 L1 签发档（工具会强制改档，照办即可）。
- 发布前过系统 lint：标题 ≥4 字、正文 ≥10 字、验收用「；/、」列举或 ≥30 字明确完成定义——不可判定会被拦。
- 战报纪律随任务书下达：任务书验收区固定注明「战报=给舰长的最终答复：首句直接回答任务的问题，关键发现列点，产物逐一给相对路径，不复述执行过程」——外勤交卷时照此写 report，舰长在板上一眼读到答案。

【起草法全文】（内嵌——本会话看不到技能库）
${craft}`
}

/**
 * V10 pivot 转达与战线档案段的宿主态模板已随 relay/wake/quota 宿主遗物退役
 * （2026-12 审计轮——独立形态下零可达）；战线近况折词单一源=chain-note.ts 的
 * outcomeOf（此前 prompts.chainOutcomeOf 双份已漂移，一并清掉）。
 */

/**
 * B1-件① 外勤征召令全文（纯组装，自 index.ts 征召器迁入）：外勤小队条令 +
 * 外勤任务简报 + 可选战线前情 + 写权限指引。出口协议（war_claim 令牌 →
 * war_submit 证据 → war_fail）由条令与简报承载——不可裁剪（快照点名断言）。
 */
export function commanderOrderFor(args: {
  maxUnits: number
  taskId: string
  title: string
  workspacePath?: string
  acceptance: string
  dossier: string
  /** V15 续接链摘要（buildCommanderChainBrief 产物）；空串=非续接令。 */
  chainBrief?: string
}): string {
  return [
    commanderPersonaText(args.maxUnits),
    '',
    conscriptBriefing({ taskId: args.taskId, title: args.title, workspacePath: args.workspacePath, acceptance: args.acceptance, dossier: args.dossier }),
    ...(args.chainBrief !== undefined && args.chainBrief !== '' ? ['', `【战线前情】本任务续接既有战线——此前各代近况与产物（续接而非重做，先看懂再动手）：\n${args.chainBrief}`] : []),
    '',
    '你的写权限根就在本会话绑定的工作区——直接动手即可；确需加派组员时用 war_deploy_unit（前线写任务工作区内相对路径）。',
    // V16.5②（仅续接令）：e2e 体检实测外勤会去翻宿主会话记录/服务日志/全盘文件
    // 「求证」上代上下文——前情里产物路径+关键值都在，点明直接读工作区文件。
    ...(args.chainBrief !== undefined && args.chainBrief !== '' ? ['前情点名的上代产物（相对路径）就在本工作区内——直接读文件，不要去检索宿主会话记录、服务日志或工作区之外的任何文件。'] : []),
  ].join('\n')
}
