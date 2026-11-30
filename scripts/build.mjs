/**
 * stardeck 构建（esbuild，无框架）——三产物：
 *   dist/cli.mjs             —— node 侧全量 bundle（daemon 是库模块打进 cli，运行零依赖）
 *   dist/client.js           —— 板 UI 整页 bundle（react+three 打进去，IIFE）
 *   dist/mcp-bridge.mjs      —— MCP 桥原样拷贝（node 直跑）
 * public/index.html 不进 dist：daemon 静态服务恒以「here 同级/上级」候选解析，
 * 四种布局（dev/构建/npm 包/桌面壳）落点都是包根/仓库根的 public/——dist/public
 * 拷贝从未被任何服务路径读过（2026-12 审计轮退役）。
 */
import { build } from 'esbuild'
import { copyFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const dist = join(root, 'dist')
mkdirSync(dist, { recursive: true })

await build({
  entryPoints: [join(root, 'src/cli.ts')],
  outfile: join(dist, 'cli.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: false,
  logLevel: 'warning',
})
await build({
  entryPoints: [join(root, 'src/client-standalone.tsx')],
  outfile: join(dist, 'client.js'),
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  jsx: 'automatic',
  loader: { '.tsx': 'tsx' },
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  sourcemap: false,
  logLevel: 'warning',
})
copyFileSync(join(root, 'src/mcp-bridge.mjs'), join(dist, 'mcp-bridge.mjs'))
console.log('build ok: dist/cli.mjs + dist/client.js + dist/mcp-bridge.mjs（public/index.html 留在包根——静态服务路径）')
