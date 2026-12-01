/**
 * B1-件③ JSONL 装载缓存：进程内 mtime+size 指纹缓存「原始事件数组」。三条
 * append-only 日志（campaigns/directives/threads）+ planets 的读取原先每次
 * readFileSync 全量重读——板请求、引信 tick、SSE 连接周期全是 O(总事件数) 的
 * 磁盘读。指纹与 boardRevision 同思路：append 必然改 size（append-only 纪律），
 * 不存在同尺寸覆写，mtime+size 联合判据可靠。
 *
 * 只缓存「解析后的原始事件数组」，不缓存 fold 结果——fold 是纯 CPU（微秒级），
 * IO+JSON.parse 才是大头。缓存数组以 Object.freeze 返回（对抗审查 2026-09-23
 * 自插件仓回流）：跨调用方共享的是冻结引用，消费者原地 .sort()/.push() 在严格
 * 模式下直接抛 TypeError——可变对象共享的毒化风险被结构性封死，不再依赖各
 * 调用点自律。state.json 不进缓存（writeFileSync 覆写式，同尺寸覆写真实存在）。
 * @module dsh-plugin-warroom/fold-cache
 */

import { readFileSync, statSync } from 'node:fs'

interface CacheEntry {
  readonly mtimeMs: number
  readonly size: number
  readonly value: unknown
}

const cache = new Map<string, CacheEntry>()

/** 探针计数器（只增不减；测试与 trace 用——「未变更→零重读」的机检判据）。 */
const probe = { fileReads: 0, cacheHits: 0 }

/**
 * Read one JSONL log through the fingerprint cache. `parse` receives a
 * trimmed non-empty line and returns the parsed value (throw to skip a torn
 * line — same discipline as the old per-loop try/catch). A file that stops
 * existing clears its entry and reads as empty.
 */
export function readJsonlCached<T>(file: string, parse: (line: string) => T): T[] {
  let st: { mtimeMs: number; size: number }
  try {
    st = statSync(file)
  } catch {
    cache.delete(file)
    return []
  }
  const hit = cache.get(file)
  if (hit !== undefined && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    probe.cacheHits += 1
    return hit.value as T[] // 冻结引用（见模块注释）：命中与未命中同一份不可变底账
  }
  probe.fileReads += 1
  const value: T[] = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    try {
      value.push(parse(trimmed))
    } catch {
      // Crash-torn tail line: ignore, the log stays append-only.
    }
  }
  // 冻结引用以 T[] 面示调用方（既有消费面零改动）；运行时原地变异照抛 TypeError。
  const frozen = Object.freeze(value) as T[]
  cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, value: frozen })
  return frozen
}

/** Cache counters for tests and trace（B1-件③ 机检判据的读计数器）。 */
export function foldCacheProbe(): Readonly<{ fileReads: number; cacheHits: number }> {
  return { ...probe }
}

/**
 * fold 结果跨调用记忆（2026-12 性能刀）：readJsonlCached 未变更时返回**同一
 * 冻结引用**——以输入数组身份为键的 WeakMap 让纯 CPU 的 fold 在账本静止期
 * 变成 O(1) 查表（15s 三 tick 与板投影对千级事件账本的重复 fold 不再逐次
 * 重算）。账本一追加即新数组=WeakMap 自然失效，无需手工失效。
 * 纪律：memo 数组浅冻结（严格模式下原地 sort/push 直接抛 TypeError）——
 * 与 readJsonlCached 的冻结引用同一道防线，可变共享的投毒风险结构性封死。
 */
export function foldMemo<E, R>(fold: (events: ReadonlyArray<E>) => R): (events: ReadonlyArray<E>) => R {
  const memo = new WeakMap<object, R>()
  return (events) => {
    const hit = memo.get(events as unknown as object)
    if (hit !== undefined) return hit
    const out = fold(events)
    if (Array.isArray(out)) Object.freeze(out)
    memo.set(events as unknown as object, out)
    return out
  }
}

/** Test hook: drop every cached entry (fresh tmp dirs make this a no-op in prod). */
export function __resetFoldCacheForTests(): void {
  cache.clear()
  probe.fileReads = 0
  probe.cacheHits = 0
}
