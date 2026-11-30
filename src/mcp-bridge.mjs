/**
 * stardeck MCP 桥（stdio JSON-RPC，随包发布）。
 * 外部 agent（opencode/codex/…经项目级 MCP 配置）把它当 MCP server 拉起；
 * 工具调用转发给 daemon 的 HTTP 面。stdout 只走协议帧——不许 console.log。
 *
 * 两张脸（--face，缺省 war=执行者面字节不变）：
 *   war   工具面=全套 war_*（执行者用；STARDECK_AGENT 透传调用方身份）。
 *   proxy 座席面=D29 外接代理舰长（只读四件+submit_reply 一件，执行者 war_*
 *         一件不出；STARDECK_PROXY_TOKEN 必填——签发自 POST /warroom/api/proxy/seats）。
 *
 * 环境：STARDECK_HTTP（daemon 基址，默认 http://127.0.0.1:3970）/
 * STARDECK_AGENT（war 面）/ STARDECK_PROXY_TOKEN（proxy 面）。
 */
import readline from 'node:readline'
import { readFileSync } from 'node:fs'

const argv = process.argv.slice(2)
let face = 'war'
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--face' && argv[i + 1] !== undefined) { face = argv[i + 1]; i++ }
}
if (face !== 'war' && face !== 'proxy') {
  process.stderr.write(`[stardeck] 未知 --face：${face}（可用 war | proxy）\n`)
  process.exit(2)
}
const HTTP = process.env.STARDECK_HTTP ?? 'http://127.0.0.1:3970'
const AGENT = process.env.STARDECK_AGENT ?? 'anonymous'
const TOKEN = process.env.STARDECK_PROXY_TOKEN ?? ''

// serverInfo.version 如实上报包版本（曾钉死 0.1.0）：dev=src/ 与发布=dist/ 两种
// 布局的 package.json 都在 ../；读不到（如裁剪包）按 0.0.0 兜底。
let PKG_VERSION = '0.0.0'
try { PKG_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? PKG_VERSION } catch { /* 无包元数据 */ }

const rl = readline.createInterface({ input: process.stdin })
const send = obj => process.stdout.write(`${JSON.stringify(obj)}\n`)

rl.on('line', line => {
  const text = line.trim()
  if (text === '') return
  let msg
  try { msg = JSON.parse(text) } catch { return }
  if (msg.id === undefined || msg.id === null) return // notification：不回帧
  handle(msg).then(send, err => send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: err instanceof Error ? err.message : String(err) } }))
})

async function post(path, body) {
  const res = await fetch(`${HTTP}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  if (!res.ok) throw new Error(`daemon ${path} -> HTTP ${res.status}`)
  return res.json()
}

async function handle(msg) {
  const { id, method } = msg
  const params = msg.params ?? {}
  if (method === 'initialize') {
    return { jsonrpc: '2.0', id, result: { protocolVersion: params.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: face === 'proxy' ? 'stardeck-proxy' : 'stardeck', version: PKG_VERSION } } }
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} }
  if (face === 'proxy') {
    if (TOKEN === '') {
      return { jsonrpc: '2.0', id, error: { code: -32002, message: 'proxy 脸缺 STARDECK_PROXY_TOKEN——先向 daemon POST /warroom/api/proxy/seats 签发座席。' } }
    }
    if (method === 'tools/list') {
      const tools = await (await fetch(`${HTTP}/warroom/api/proxy/mcp/tools?token=${encodeURIComponent(TOKEN)}`)).json()
      return { jsonrpc: '2.0', id, result: { tools } }
    }
    if (method === 'tools/call') {
      const name = typeof params.name === 'string' ? params.name : ''
      const args = (params.arguments ?? {})
      const out = await post('/warroom/api/proxy/mcp/call', { token: TOKEN, name, arguments: args })
      // 工具业务失败（ok:false）也走 MCP isError 通道——错误文案本身就是教学。
      return {
        jsonrpc: '2.0', id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(out.ok ? out.result : { error: out.error }) }],
          isError: out.ok !== true,
        },
      }
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } }
  }
  if (method === 'tools/list') {
    const tools = await (await fetch(`${HTTP}/warroom/api/mcp/tools`)).json()
    return { jsonrpc: '2.0', id, result: { tools } }
  }
  if (method === 'tools/call') {
    const name = typeof params.name === 'string' ? params.name : ''
    const args = (params.arguments ?? {})
    const out = await post('/warroom/api/mcp/call', { name, arguments: args, agentId: AGENT })
    // 工具业务失败（ok:false）也走 MCP isError 通道——错误文案本身就是出口教学。
    return {
      jsonrpc: '2.0', id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(out.ok ? out.result : { error: out.error }) }],
        isError: out.ok !== true,
      },
    }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } }
}
