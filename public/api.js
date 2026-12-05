// Backend for the app. Three modes:
//  pc        - opened at 127.0.0.1:5555: everything goes through the launcher on this PC (free models, disk storage).
//  pc-bridge - the hosted site opened on Sharan's PC with "Use my PC" switched on: same as pc, via http://127.0.0.1:5555.
//  cloud     - the hosted site for everyone else: free Pollinations model, chats saved in this browser (IndexedDB),
//              web search/page reading through the site's own serverless functions.
export let mode = 'cloud'
let BASE = ''
const PC = 'http://127.0.0.1:5555'
const USE_PC_KEY = 'sharan.usePC'

export function pcPreference() { try { return localStorage.getItem(USE_PC_KEY) === '1' } catch { return false } }
export function setPcPreference(on) { try { on ? localStorage.setItem(USE_PC_KEY, '1') : localStorage.removeItem(USE_PC_KEY) } catch {} }

export async function detectMode() {
  const onPcOrigin = ['127.0.0.1', 'localhost'].includes(location.hostname)
  if (onPcOrigin) { mode = 'pc'; BASE = ''; return mode }
  // Only probe this computer when the owner asked for it (?pc=1 or the Settings switch):
  // probing localhost from a public site would show every visitor a "local network access" prompt.
  if (new URLSearchParams(location.search).get('pc') === '1') setPcPreference(true)
  if (pcPreference()) {
    try {
      // Chrome asks the owner once to allow this site to reach their own computer.
      const r = await fetch(PC + '/api/config', { headers: { 'x-ofm-chat': '1' }, targetAddressSpace: 'loopback', signal: AbortSignal.timeout(20000) })
      if (r.ok) { mode = 'pc-bridge'; BASE = PC; return mode }
    } catch {}
  }
  mode = 'cloud'
  return mode
}

// Files saved on the PC have paths like /files/…; on the hosted site they must point at the PC.
export const fileUrl = u => (u && BASE && u.startsWith('/files/') ? BASE + u : u)

async function call(method, path, body) {
  const res = await fetch(BASE + path, {
    method, ...(BASE ? { targetAddressSpace: 'loopback' } : {}),
    headers: { 'x-ofm-chat': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  let data = null
  try { data = await res.json() } catch {}
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
  return data
}

// ---------- browser storage for cloud mode ----------
let dbPromise = null
function db() {
  dbPromise ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('sharans-llm', 1)
    req.onupgradeneeded = () => { req.result.createObjectStore('chats', { keyPath: 'id' }); req.result.createObjectStore('kv') }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbPromise
}
async function idb(store, fn, write = false) {
  const d = await db()
  return new Promise((resolve, reject) => {
    const tx = d.transaction(store, write ? 'readwrite' : 'readonly')
    const req = fn(tx.objectStore(store))
    tx.oncomplete = () => resolve(req?.result)
    tx.onerror = () => reject(tx.error || new Error('Browser storage error'))
  })
}
const kvGet = async (k, d) => (await idb('kv', s => s.get(k))) ?? d
const kvSet = (k, v) => idb('kv', s => s.put(v, k), true)
const allChats = () => idb('chats', s => s.getAll())

const blobToDataUrl = blob => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(r.error); r.readAsDataURL(blob) })

// Free images: one every ~45 s per visitor, so queue them and wait out the limit.
let imageChain = Promise.resolve(), lastImageAt = 0
function cloudImage({ prompt, width = 1024, height = 1024 }) {
  if (!prompt) return Promise.reject(new Error('prompt is required'))
  width = Math.min(Math.max(+width || 1024, 256), 2048); height = Math.min(Math.max(+height || 1024, 256), 2048)
  const run = imageChain.then(async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = lastImageAt + 46000 - Date.now()
      if (wait > 0) await new Promise(r => setTimeout(r, wait))
      const res = await fetch(`https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${width}&height=${height}&seed=${Math.floor(Math.random() * 1e9)}&nologo=true`)
      lastImageAt = Date.now()
      if (res.ok && (res.headers.get('content-type') || '').startsWith('image/')) {
        return { url: await blobToDataUrl(await res.blob()), prompt, width, height }
      }
      const text = await res.text()
      const secs = +(text.match(/Retry after (\d+)/i) || [])[1]
      if (res.status !== 402 && res.status !== 429) throw new Error(`Image service error (HTTP ${res.status})`)
      lastImageAt = Date.now() - 46000 + ((secs || 45) + 1) * 1000
    }
    throw new Error('The free image service is busy. Try again in a minute.')
  })
  imageChain = run.catch(() => {})
  return run
}

function textToDataUrl(name, content) {
  const ext = (name.split('.').pop() || '').toLowerCase()
  const types = { html: 'text/html', csv: 'text/csv', json: 'application/json', svg: 'image/svg+xml', md: 'text/markdown', js: 'text/javascript', py: 'text/x-python' }
  return 'data:' + (types[ext] || 'text/plain') + ';charset=utf-8;base64,' + btoa(unescape(encodeURIComponent(content)))
}
function bytesToBase64(bytes) {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}
const MIME_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf', csv: 'text/csv', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', mp4: 'video/mp4', webm: 'video/webm', zip: 'application/zip' }
const safeName = n => (n || 'file').replace(/[^\w.\- ]+/g, '_').replace(/\s+/g, '-').slice(-80)

const cloud = {
  config: async () => ({ mode: 'cloud', baseUrl: 'https://text.pollinations.ai/openai' }),
  listChats: async () => (await allChats()).map(c => ({ id: c.id, title: c.title, updatedAt: c.updatedAt })).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
  getChat: async id => { const c = await idb('chats', s => s.get(id)); if (!c) throw new Error('Chat not found'); return c },
  saveChat: async chat => { await idb('chats', s => s.put(chat), true); return { ok: true } },
  deleteChat: async id => { await idb('chats', s => s.delete(id), true); return { ok: true } },
  getMemory: () => kvGet('memory', []),
  saveMemory: list => kvSet('memory', list),
  getSettings: () => kvGet('settings', {}),
  saveSettings: s => kvSet('settings', s),
  search: async (query, max) => call('POST', '/api/tools/search', { query, max, tavilyKey: (await kvGet('settings', {})).tavilyKey }),
  fetchPage: url => call('POST', '/api/tools/fetch', { url }),
  image: cloudImage,
  video: async () => { throw new Error('Video generation needs a paid API key and only works in the PC version. Offer an animated GIF via run_python instead.') },
  searchChats: async query => {
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
    const hits = []
    for (const chat of await allChats()) for (const m of chat.messages || []) {
      if (typeof m.content !== 'string') continue
      const low = m.content.toLowerCase()
      if (words.length && words.every(w => low.includes(w))) {
        const i = low.indexOf(words[0])
        hits.push({ chatId: chat.id, chatTitle: chat.title, role: m.role, date: chat.updatedAt, excerpt: m.content.slice(Math.max(0, i - 200), i + 400) })
      }
    }
    return { query, results: hits.sort((a, b) => (b.date || 0) - (a.date || 0)).slice(0, 8) }
  },
  saveText: async (name, content) => ({ url: textToDataUrl(name, String(content ?? '')), name: safeName(name), size: new Blob([String(content ?? '')]).size }),
  saveBytes: async (name, bytes) => ({ url: `data:${MIME_BY_EXT[(name.split('.').pop() || '').toLowerCase()] || 'application/octet-stream'};base64,${bytesToBase64(bytes)}`, name: safeName(name), size: bytes.length }),
}

const pc = {
  config: () => call('GET', '/api/config'),
  listChats: () => call('GET', '/api/chats'),
  getChat: id => call('GET', `/api/chats/${id}`),
  saveChat: chat => call('PUT', `/api/chats/${chat.id}`, chat),
  deleteChat: id => call('DELETE', `/api/chats/${id}`),
  getMemory: () => call('GET', '/api/memory'),
  saveMemory: list => call('PUT', '/api/memory', list),
  getSettings: () => call('GET', '/api/settings'),
  saveSettings: s => call('PUT', '/api/settings', s),
  search: (query, max) => call('POST', '/api/tools/search', { query, max }),
  fetchPage: url => call('POST', '/api/tools/fetch', { url }),
  image: args => call('POST', '/api/tools/image', args),
  video: args => call('POST', '/api/tools/video', args),
  searchChats: query => call('POST', '/api/tools/search-chats', { query }),
  saveText: (name, content) => call('POST', '/api/files', { name, content }),
  saveBytes: (name, bytes) => call('POST', '/api/files', { name, base64: bytesToBase64(bytes) }),
}

// `api.x(...)` always goes to the backend for the current mode.
export const api = new Proxy({}, { get: (_, k) => (mode === 'cloud' ? cloud : pc)[k] })

// Model endpoint details for llm.js.
export function modelEndpoint(cfg) {
  if (mode === 'cloud') return { baseUrl: cfg.baseUrl, headers: {} }
  return { baseUrl: BASE + cfg.baseUrl, headers: { 'x-ofm-chat': '1' }, fetchOpts: BASE ? { targetAddressSpace: 'loopback' } : {} }
}
