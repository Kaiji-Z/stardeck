/**
 * B1-件④ 全局状态 tiny-pointer——缺文件默认态 / 坏 JSON 降级 / save→load 往返 /
 * 原子写（resolveStateDir 的 DSH_HOME 宿主面已随独立形态退役，2026-12 审计轮）。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadWarState, newCampaignId, saveWarState, stateFilePath } from '../src/state.ts'

function tmpDir(): string {
  return mkdtempSync(join(tmpdir(), 'warroom-state-'))
}

test('件④: 缺文件 → 默认关停态；坏 JSON → 同样默认态', () => {
  const dir = tmpDir()
  try {
    assert.deepEqual(loadWarState(dir), { version: 2, active: false })
    writeFileSync(stateFilePath(dir), '{broken json')
    assert.deepEqual(loadWarState(dir), { version: 2, active: false }, '坏 JSON 不炸，降级默认态')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('件④: save → load 往返（active + 指针字段；非法字段被规整掉）', () => {
  const dir = tmpDir()
  try {
    saveWarState(dir, { version: 2, active: true, hqSessionId: 's1', commanderChildId: 'c1' })
    assert.deepEqual(loadWarState(dir), { version: 2, active: true, hqSessionId: 's1', commanderChildId: 'c1' })
    // 手写脏账：active 非 true / 指针非字符串 → 读回规整。
    writeFileSync(stateFilePath(dir), JSON.stringify({ version: 2, active: 'yes', hqSessionId: 42 }))
    const dirty = loadWarState(dir)
    assert.equal(dirty.active, false)
    assert.equal(dirty.hqSessionId, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('件④/对抗审查 A4（插件仓回流）: 原子写——tmp 中转不残留；覆盖式二次 save 语义不变', () => {
  const dir = tmpDir()
  try {
    saveWarState(dir, { version: 2, active: true, hqSessionId: 'hq-1' })
    saveWarState(dir, { version: 2, active: true, hqSessionId: 'hq-2' }) // rename 覆盖已存在的旧文件
    assert.deepEqual(loadWarState(dir), { version: 2, active: true, hqSessionId: 'hq-2', commanderChildId: undefined }, 'save→load 往返，后写覆盖前写')
    assert.equal(existsSync(stateFilePath(dir)), true)
    assert.equal(existsSync(`${stateFilePath(dir)}.tmp`), false, 'tmp 中转文件不残留')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('件④/2026-12 审计轮: newCampaignId 8hex 随机尾——与 directives 同款防碰撞', () => {
  const stamp = new Date('2026-12-01T10:00:00Z')
  const ids = new Set(Array.from({ length: 200 }, () => newCampaignId(stamp)))
  // 同秒批量 200 个：8hex 碰撞概率 ~200²/2/16⁸≈7e-6——实测应零碰撞。
  assert.equal(ids.size, 200, '同秒 200 个 id 零碰撞')
  for (const x of ids) assert.match(x, /^\d{8}-\d{6}-[0-9a-f]{8}$/, 'id 形如 <日期8>-<时间6>-<8hex>')
})
