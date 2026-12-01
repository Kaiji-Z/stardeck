/**
 * 执行者适配层新面（HANDOFF②③）的确定性回归：
 * - injectOpencodeMcp（③ bound 合并注入）：全新直写 / 既有逐键合并保用户键 /
 *   首动备份原件 / 幂等重注入刷新身份 / 坏 JSON 拒绝覆盖（不毁用户配置）；
 * - codex/pi 适配器（② 面在但不撒谎）：spawn 落教学错误（含探测命令与接线
 *   指引），注册表三席在位；
 * - spawnHeadlessOpencode 框定产物：简报落地 + MCP 注入 + 日志前缀角色制。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { injectOpencodeMcp, injectPiExtension, codexExecArgs, piPrintArgs, ADAPTERS, spawnHeadlessOpencode, executorBrief } from '../src/executor.ts'
import { appendDossierEntry } from '../src/dossier.ts'

function tmpDir(): string {
  return mkdtempSync(join(tmpdir(), 'stardeck-exec-'))
}

const injectArgs = { http: 'http://127.0.0.1:3970', agentId: 'oc-t1-abc' }

test('injectOpencodeMcp：全新工作区直写（$schema + stardeck 桥 + 身份 env）', () => {
  const dir = tmpDir()
  try {
    injectOpencodeMcp(dir, injectArgs)
    const cfg = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8')) as Record<string, any>
    assert.equal(cfg.$schema, 'https://opencode.ai/config.json')
    assert.equal(cfg.mcp.stardeck.type, 'local')
    assert.equal(cfg.mcp.stardeck.environment.STARDECK_HTTP, injectArgs.http)
    assert.equal(cfg.mcp.stardeck.environment.STARDECK_AGENT, injectArgs.agentId)
    assert.ok(cfg.mcp.stardeck.command[1]!.endsWith('mcp-bridge.mjs'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('injectOpencodeMcp（③）：bound 工作区逐键合并——用户键与 mcp.* 全保留 + 首动备份原件', () => {
  const dir = tmpDir()
  try {
    const userCfg = { $schema: 'https://opencode.ai/config.json', theme: 'dark', mcp: { other: { type: 'local', command: ['x'] } }, keybindings: { run: 'f5' } }
    const dirPath = join(dir, 'bound-proj')
    mkdirSync(dirPath, { recursive: true })
    writeFileSync(join(dirPath, 'opencode.json'), `${JSON.stringify(userCfg, null, 2)}\n`, 'utf8')
    injectOpencodeMcp(dirPath, injectArgs)
    const cfg = JSON.parse(readFileSync(join(dirPath, 'opencode.json'), 'utf8')) as Record<string, any>
    assert.equal(cfg.theme, 'dark')
    assert.equal(cfg.keybindings.run, 'f5')
    assert.equal(cfg.mcp.other.command[0], 'x')
    assert.equal(cfg.mcp.stardeck.environment.STARDECK_AGENT, injectArgs.agentId)
    const backup = readFileSync(join(dirPath, '.stardeck', 'opencode.json.pre-stardeck'), 'utf8')
    assert.equal(backup, `${JSON.stringify(userCfg, null, 2)}\n`) // 备份=用户原件原字节
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('injectOpencodeMcp：幂等重注入只刷新 stardeck 身份，备份不二次覆盖', () => {
  const dir = tmpDir()
  try {
    mkdirSync(join(dir, '.stardeck'), { recursive: true })
    const userCfg = { mcp: { mine: { type: 'local', command: ['keep'] } } }
    writeFileSync(join(dir, 'opencode.json'), `${JSON.stringify(userCfg)}\n`, 'utf8')
    injectOpencodeMcp(dir, { http: 'http://h1', agentId: 'oc-a' })
    injectOpencodeMcp(dir, { http: 'http://h2', agentId: 'oc-b' }) // 二次征召换身份
    const cfg = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8')) as Record<string, any>
    assert.equal(cfg.mcp.mine.command[0], 'keep')
    assert.equal(cfg.mcp.stardeck.environment.STARDECK_AGENT, 'oc-b')
    assert.equal(cfg.mcp.stardeck.environment.STARDECK_HTTP, 'http://h2')
    assert.equal(readFileSync(join(dir, '.stardeck', 'opencode.json.pre-stardeck'), 'utf8'), `${JSON.stringify(userCfg)}\n`) // 仍是首动前的原件
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('injectOpencodeMcp：坏 JSON 拒绝覆盖（stardeck 不毁用户配置）', () => {
  const dir = tmpDir()
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'opencode.json'), '{ 不是 json', 'utf8')
    assert.throws(() => injectOpencodeMcp(dir, injectArgs), /拒绝覆盖/)
    assert.equal(readFileSync(join(dir, 'opencode.json'), 'utf8'), '{ 不是 json') // 原样未动
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('pi 注入：.pi/extensions/stardeck-tools.ts 注册出口协议三工具（typebox 契约 + 身份回连 env 兜底），幂等重写零备份', () => {
  const dir = tmpDir()
  try {
    injectPiExtension(dir, { http: 'http://h', agentId: 'oc-p' })
    const src = readFileSync(join(dir, '.pi', 'extensions', 'stardeck-tools.ts'), 'utf8')
    assert.ok(src.includes('import { Type } from "typebox"'))
    for (const tool of ['war_claim', 'war_submit', 'war_fail']) {
      assert.ok(src.includes(`name: "${tool}"`), tool)
    }
    assert.ok(src.includes('/warroom/api/tools/call'))
    assert.ok(src.includes(JSON.stringify('http://h')))
    assert.ok(src.includes('attempt_id'))
    assert.ok(src.includes('tests_evidence'), '取证轨迹参数缺席（V19.12 出口协议教学）')
    // 幂等：同身份重写内容相同→无备份；异源同名文件→首动备份一次。
    injectPiExtension(dir, { http: 'http://h', agentId: 'oc-p' })
    assert.ok(!existsSync(join(dir, '.stardeck', 'pi-extension.pre-stardeck')))
    
    writeFileSync(join(dir, '.pi', 'extensions', 'stardeck-tools.ts'), '// 用户手改版\n', 'utf8')
    injectPiExtension(dir, { http: 'http://h', agentId: 'oc-p2' })
    assert.equal(readFileSync(join(dir, '.stardeck', 'pi-extension.pre-stardeck'), 'utf8'), '// 用户手改版\n')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('argv 构造（纯）：codex exec 框定旗序 / pi -p 一次性 + --approve 放行项目扩展', () => {
  // V19.13 win32 沙箱分野：0.153 新沙箱拦一切命令（实弹三连拒）——win32=
  // danger-full-access，其余平台 workspace-write（期望值按平台同式计算）。
  const sandbox = process.platform === 'win32' ? 'danger-full-access' : 'workspace-write'
  assert.deepEqual(
    codexExecArgs({ workspacePath: '/w/t1', model: '', prompt: 'P' }),
    ['exec', '--skip-git-repo-check', '--json', '--sandbox', sandbox, '-C', '/w/t1', 'P'],
  )
  assert.deepEqual(
    codexExecArgs({ workspacePath: '/w/t1', model: 'glm-5.2', prompt: 'P' }),
    ['exec', '--skip-git-repo-check', '--json', '--sandbox', sandbox, '-C', '/w/t1', '-m', 'glm-5.2', 'P'],
  )
  assert.deepEqual(piPrintArgs({ model: '', prompt: 'P' }), ['--approve', '-p', 'P'])
  assert.deepEqual(piPrintArgs({ model: 'zai/glm-5.2', prompt: 'P' }), ['--approve', '-p', '--model', 'zai/glm-5.2', 'P'])
  assert.deepEqual(
    codexExecArgs({ workspacePath: '/w', model: 'glm-5.2', modelProvider: 'zai', prompt: 'P' }),
    ['exec', '--skip-git-repo-check', '--json', '--sandbox', sandbox, '-C', '/w', '-c', 'model_provider=zai', '-m', 'glm-5.2', 'P'],
  )
  // V19.13 垫片优先：codexShimBase 非空=完整 provider 定义五旗压过裸 modelProvider。
  const shimArgv = codexExecArgs({ workspacePath: '/w', model: 'glm-5.2', modelProvider: 'zai', codexShimBase: 'http://127.0.0.1:3975/v1/', prompt: 'P' })
  assert.ok(shimArgv.includes('-c') && shimArgv.some(a => a.startsWith('model_provider=stardeck_shim')), shimArgv.join(' '))
  assert.ok(shimArgv.some(a => a === 'model_providers.stardeck_shim.base_url="http://127.0.0.1:3975/v1"'))
  assert.ok(!shimArgv.some(a => a.startsWith('model_provider=zai')), '垫片在场时裸 provider 不落')
  // MCP 注入走 -c 覆盖（0.44 实测：项目级 .codex/config.toml 旧版不加载）。
  const mcpArgv = codexExecArgs({ workspacePath: '/w', model: '', prompt: 'P', mcp: { command: 'node', args: ['b.mjs'], env: { STARDECK_HTTP: 'http://h', STARDECK_AGENT: 'oc-x' } } })
  assert.ok(mcpArgv.includes('-c') && mcpArgv.some(a => a.startsWith('mcp_servers.stardeck.command="node"')), mcpArgv.join(' '))
  assert.ok(mcpArgv.includes('mcp_servers.stardeck.args=["b.mjs"]'))
  assert.ok(mcpArgv.includes('mcp_servers.stardeck.env={ STARDECK_HTTP = "http://h", STARDECK_AGENT = "oc-x" }'))
})

test('适配器注册表三席在位（opencode 实弹 / codex+pi 契约实装）', () => {
  assert.equal(ADAPTERS.opencode!.id, 'opencode')
  assert.equal(ADAPTERS.codex!.id, 'codex')
  assert.equal(ADAPTERS.pi!.id, 'pi')
  // codex/pi 简报的接入面措辞分叉：pi 无 MCP，走扩展面教学。
  const face = { taskId: 't1', title: 'x', acceptance: 'y', workspacePath: '/w', http: 'http://h', agentId: 'oc-z', model: '', modelProvider: '', executorBin: '', stateDir: '/s' }
  assert.ok(executorBrief(face, 'pi-extension').includes('stardeck 扩展'))
  assert.ok(executorBrief(face).includes('MCP 服务'))
})

test('credEnv 贯穿契约：八适配器 spawn 字面量必须透传共享凭证（2026-11-18 实弹教训——dshAdapter 漏传致注入蒸发，npm dsh MISSING_CREDENTIAL 秒退循环）', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const src = readFileSync(fileURLToPath(new URL('../src/executor.ts', import.meta.url)), 'utf8')
  const seats = ['opencode', 'codex', 'pi', 'zcode', 'dsh', 'claude', 'gemini', 'qwen']
  for (const seat of seats) {
    const m = new RegExp(`export const ${seat}Adapter: ExecutorAdapter = \\{[\\s\\S]*?\\n\\}`, 'm').exec(src)
    assert.ok(m !== null, `${seat}Adapter 块找到`)
    assert.ok(m![0].includes('credEnv'), `${seat}Adapter spawn 字面量必须透传 credEnv（共享凭证→子进程 env 的单一通路）`)
  }
  // ExecutorSpawnArgs 契约字段在档（适配器透传的类型底座）。
  assert.ok(src.includes('credEnv?: Record<string, string>'), 'ExecutorSpawnArgs.credEnv 字段在档')
})

test('credEnv 贯穿契约（daemon 侧续跑投递）：每处 deliverVia* 调用必须带 env: childEnv(credEnv, …)（2026-12-01 审计轮——pushToStaff 判定回推漏带，key 只在 config 时 pi RPC 子进程零凭证起跑必败）', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const src = readFileSync(fileURLToPath(new URL('../src/daemon.ts', import.meta.url)), 'utf8')
  const re = /deliverVia(?:Rpc|Opencode)\(\{/g
  let m: RegExpExecArray | null
  let n = 0
  while ((m = re.exec(src)) !== null) {
    n++
    const window = src.slice(m.index, m.index + 600)
    assert.ok(window.includes('env: childEnv(credEnv'), `第 ${n} 处 deliverVia* 调用必须透传共享凭证 env（共享凭证→续跑子进程 env 的单一通路不许再断）`)
  }
  assert.ok(n >= 6, `daemon 侧续跑投递调用点应在档（实见 ${n}：relayTo/答复×2/判定回推/计划回推×2/板上答复×2/进件投递×2）`)
})

test('V19 腿1 战报纪律：三 face 简报都教「report=给舰长的最终答复」（结论先行/产物相对路径/不复述过程）', () => {
  const face = { taskId: 't1', title: 'x', acceptance: 'y', workspacePath: '/w', http: 'http://h', agentId: 'oc-z', model: '', modelProvider: '', executorBin: '', stateDir: '/s' }
  for (const f of ['mcp', 'pi-extension', 'http'] as const) {
    const brief = executorBrief(face, f)
    assert.ok(brief.includes('给舰长的最终答复'), `${f} face 教受众`)
    assert.ok(brief.includes('结论先行'), `${f} face 教首句结论`)
    assert.ok(brief.includes('相对路径'), `${f} face 教产物指路`)
    assert.ok(brief.includes('不复述执行过程'), `${f} face 教过程退后`)
  }
})

test('win32 spawn 通道：.cmd 垫片给教学错误；JS 入口经 node 直跑（首弹实测的坑）', async () => {
  const dir = tmpDir()
  try {
    const args = { taskId: 't1', title: 'x', acceptance: 'y', workspacePath: dir, http: 'http://h', agentId: 'oc-c', model: '', modelProvider: '', executorBin: 'codex.cmd', stateDir: dir }
    if (process.platform === 'win32') {
      await assert.rejects(() => ADAPTERS.codex!.spawn(args), /\.cmd 垫片/)
    }
    // JS 入口（假 CLI=node 脚本即刻退场）→ 框定产物齐、进程退场记账。
    const fake = join(dir, 'fake-cli.js')
    writeFileSync(fake, 'process.exit(3)\n', 'utf8')
    const piArgs = { ...args, executorBin: fake }
    const session = await ADAPTERS.pi!.spawn(piArgs)
    assert.ok(existsSync(join(dir, '.pi', 'extensions', 'stardeck-tools.ts')))
    await new Promise<void>(resolve => { if (session.exitCode !== null) resolve(); else session.child.once('exit', () => resolve()) })
    assert.equal(session.exitCode, 3)
    await new Promise(r => setTimeout(r, 100))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('executorBrief 履历接线（2026-12 断头路修复）：档案条目随令注入；缺席=无履历段', () => {
  const dir = tmpDir()
  try {
    // 缺席：无履历段（诚实沉默，不吐悬空段头；persona 提及「履历档案」不在此列）。
    const empty = executorBrief({ taskId: 't-9', title: '示例', acceptance: '验收', workspacePath: dir, http: 'http://h', agentId: 'oc-t9', model: '', executorBin: 'x', stateDir: dir })
    assert.ok(!empty.includes('【工作区履历】'))
    // 有档案：条目进令（写路径 tools.archive 在产——简报终于读它了）。
    appendDossierEntry(dir, dir, '任务一', '结果：收官（通过）。败因无。', '2026-12-01T00:00:00Z')
    const withHistory = executorBrief({ taskId: 't-9', title: '示例', acceptance: '验收', workspacePath: dir, http: 'http://h', agentId: 'oc-t9', model: '', executorBin: 'x', stateDir: dir })
    assert.ok(withHistory.includes('【工作区履历】'))
    assert.ok(withHistory.includes('任务一'))
    assert.ok(withHistory.includes('收官'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('spawnHeadlessOpencode：框定产物——简报落地 + MCP 注入 + 角色日志前缀', async () => {
  const dir = tmpDir()
  try {
    const brief = executorBrief({ taskId: 't-9', title: '示例', acceptance: '验收一；验收二', workspacePath: dir, http: 'http://h', agentId: 'oc-t9', model: '', executorBin: 'x', stateDir: dir })
    const session = await spawnHeadlessOpencode({
      workspacePath: dir, brief, title: 'stardeck:t-9', http: 'http://h', agentId: 'oc-t9',
      model: '', executorBin: process.execPath, stateDir: dir, role: 'executor',
    })
    // executorBin=node + opencode 参数 → 进程即刻报错退出，但框定产物必须齐：
    assert.ok(existsSync(join(dir, '.stardeck', 'brief.md')))
    assert.equal(readFileSync(join(dir, '.stardeck', 'brief.md'), 'utf8'), brief)
    const cfg = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8')) as Record<string, any>
    assert.equal(cfg.mcp.stardeck.environment.STARDECK_AGENT, 'oc-t9')
    assert.ok(session.logPath.endsWith('executor-oc-t9.log'))
    const staffSession = await spawnHeadlessOpencode({
      workspacePath: dir, brief: '大副简报', title: 'stardeck:staff:s1', http: 'http://h', agentId: 'staff-s1',
      model: '', executorBin: process.execPath, stateDir: dir, role: 'staff',
    })
    assert.ok(staffSession.logPath.endsWith('staff-staff-s1.log'))
    // 等进程退场、日志流收口再清理（Windows 目录锁——进程/句柄未断 rmSync 即 EPERM）。
    for (const s of [session, staffSession]) {
      if (s.exitCode !== null) continue
      await new Promise<void>(resolve => s.child.once('exit', () => resolve()))
    }
    await new Promise(r => setTimeout(r, 100))
    assert.notEqual(session.exitCode, null) // 假 bin 必须退场（exit code 已记账）
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('V24.1 seatAgentPrefix：编号前缀=席别（oc- 全席遗留退场）', async () => {
  const { seatAgentPrefix, SEAT_AGENT_PREFIX } = await import('../src/executor.ts')
  assert.equal(seatAgentPrefix('opencode'), 'oc')
  assert.equal(seatAgentPrefix('pi'), 'pi')
  assert.equal(seatAgentPrefix('zcode'), 'zx')
  assert.equal(seatAgentPrefix('claude'), 'cl')
  assert.equal(seatAgentPrefix('codex'), 'cx')
  assert.equal(seatAgentPrefix('dsh'), 'dsh')
  assert.equal(seatAgentPrefix('gemini'), 'gm')
  assert.equal(seatAgentPrefix('qwen'), 'qw')
  // 未知席=退前两字符，不抛错（新席先能跑再补表）。
  assert.equal(seatAgentPrefix('mistral'), 'mi')
  assert.ok(Object.keys(SEAT_AGENT_PREFIX).length >= 8)
})

test('D41+ 席位适配（2026-11-12 五席升 latest）：pi ZAI_API_KEY 桥 + dsh anthropic 面改译', async () => {
  const { piSeatEnv, dshDeepseekBaseUrl } = await import('../src/executor.ts')
  // dsh 0.2.2 wire 改译：z.ai OpenAI 面 → 同域 anthropic 面；非 z.ai 域透传。
  assert.equal(dshDeepseekBaseUrl('https://api.z.ai/api/coding/paas/v4'), 'https://api.z.ai/api/anthropic', 'coding 面（v4 前缀）改译')
  assert.equal(dshDeepseekBaseUrl('https://api.z.ai/api/paas/v4'), 'https://api.z.ai/api/anthropic', '开放平台面改译')
  assert.equal(dshDeepseekBaseUrl('https://api.deepseek.com/anthropic'), 'https://api.deepseek.com/anthropic', '官方面透传')
  assert.equal(dshDeepseekBaseUrl('https://my-gw.local/v1'), 'https://my-gw.local/v1', '自定义网关透传（自负责）')
  assert.equal(dshDeepseekBaseUrl('not a url'), 'not a url', '非 URL 形态透传（诚实报错归上游）')
  // pi 1.x env 桥：ZAI_API_KEY 显式在场恒优先；缺席时 Z_AI_API_KEY 补位；都缺不动。
  const prevZai = process.env.ZAI_API_KEY, prevZ = process.env.Z_AI_API_KEY
  try {
    delete process.env.ZAI_API_KEY
    process.env.Z_AI_API_KEY = 'sk-old-style'
    const bridged = piSeatEnv({ STARDECK_HTTP: 'http://x' })
    let env = bridged
    assert.equal(env.ZAI_API_KEY, 'sk-old-style', '旧名补位（零迁移）')
    process.env.ZAI_API_KEY = 'sk-new-style'
    env = piSeatEnv({})
    assert.equal(env.ZAI_API_KEY, 'sk-new-style', '新名恒优先')
    delete process.env.ZAI_API_KEY
    delete process.env.Z_AI_API_KEY
    env = piSeatEnv({})
    assert.equal(env.ZAI_API_KEY, undefined, '都缺不造键')
    assert.equal(bridged.STARDECK_HTTP, 'http://x', 'extra 透传')
  } finally {
    if (prevZai !== undefined) process.env.ZAI_API_KEY = prevZai; else delete process.env.ZAI_API_KEY
    if (prevZ !== undefined) process.env.Z_AI_API_KEY = prevZ; else delete process.env.Z_AI_API_KEY
  }
})
