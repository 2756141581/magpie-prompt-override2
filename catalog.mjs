import { writeFile, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

// Only publish visible identifiers. The sandboxed UI cannot fetch the gateway.
async function catalog(addr, key, request = fetch) {
  if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/i.test(addr)) throw Error('local gateway required')
  const response = await request(`http://${addr}/v1/models`, {
    headers: key ? { Authorization: `Bearer ${key}` } : {},
    redirect: 'error', signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw Error('catalog unavailable')
  const { data } = await response.json()
  if (!Array.isArray(data)) throw Error('invalid catalog')
  return [...new Set(data.map(m => m?.id).filter(id => typeof id === 'string' && /^[^\s/]+\/\S+$/.test(id)))].sort()
}

const file = new URL('./page/local-catalog.js', import.meta.url)
let busy = false, timer
async function refresh() {
  if (busy) return
  busy = true
  const tmp = new URL(file.href + '.' + randomUUID())
  try {
    const ids = await catalog(process.env.MAGPIE_ADDR, process.env.MAGPIE_KEY).catch(() => null)
    const snapshot = JSON.stringify({ ids, time: Date.now() }).replaceAll('<', '\\u003c')
    await writeFile(tmp, `globalThis.localCatalog = ${snapshot}\n`, { flag: 'wx', mode: 0o600 })
    await rename(tmp, file)
  } catch {
    await unlink(tmp).catch(() => {})
    console.warn('[prompt-override] 无法写入本地模型目录缓存')
  } finally { busy = false }
}

export const _internal = { catalog }
export default { id: 'prompt-override-catalog', async server() {
  if (process.env.MAGPIE_ADDR && !timer) {
    void refresh().then(() => {
      // The gateway may still be starting alongside the Bun host.
      setTimeout(refresh, 1500).unref?.()
    })
    timer = setInterval(refresh, 60000)
    timer.unref?.()
  }
  return {}
} }
