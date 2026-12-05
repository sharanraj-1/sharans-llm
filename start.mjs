#!/usr/bin/env node
// Sharan's LLM: PC launcher.
// 1. Makes sure the Our Free Model server is running (starts it if not).
// 2. Serves the app on http://127.0.0.1:5555 and relays model calls to it (the API key stays on this PC).
// 3. Stores chats, memory, settings and generated files on disk in ~/.ofm-chat.
// 4. Runs the tools that need a server: web search, page reading, image/video generation, file saving.
// 5. Lets the hosted site (Vercel) use this PC when it's opened on this same computer.
import http from 'node:http'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import { webSearch, fetchPage, UA } from './server/web-tools.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC = path.join(here, 'public')
const OFM_PORT = 18900
const CHAT_PORT = Number(process.env.CHAT_PORT || 5555)
const OFM_CLI = process.env.OFM_CLI || path.resolve(here, '../clones/dsh-our-free-model/packages/standalone/cli.mjs')
const OFM_SETTINGS = path.join(process.env.OFM_HOME || path.join(os.homedir(), '.our-free-model'), 'settings.json')
const DATA = process.env.OFM_CHAT_HOME || path.join(os.homedir(), '.ofm-chat')
const CHATS = path.join(DATA, 'chats')
const FILES = path.join(DATA, 'files')
// Websites allowed to use this PC's launcher from a browser on this PC (your hosted copy of the app).
const ALLOWED_ORIGINS = new Set(['https://sharans-llm.vercel.app', ...(process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)])

for (const d of [DATA, CHATS, FILES]) fs.mkdirSync(d, { recursive: true })

// ---------- Our Free Model server ----------
async function ofmUp() {
  try {
    const res = await fetch(`http://127.0.0.1:${OFM_PORT}/v1/models`, { signal: AbortSignal.timeout(2000) })
    return res.status === 200 || res.status === 401
  } catch { return false }
}

async function ensureOfm() {
  if (await ofmUp()) { console.log(`Our Free Model already running on port ${OFM_PORT}`); return }
  if (!fs.existsSync(OFM_CLI)) throw new Error(`Can't find the Our Free Model server at ${OFM_CLI}`)
  console.log('Starting Our Free Model server...')
  const child = spawn(process.execPath, [OFM_CLI], { stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', d => process.stdout.write(`[ofm] ${d}`))
  child.stderr.on('data', d => process.stderr.write(`[ofm] ${d}`))
  const stop = () => { child.kill(); process.exit(0) }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  for (let i = 0; i < 40; i++) {
    if (await ofmUp()) return
    await new Promise(r => setTimeout(r, 500))
  }
  throw new Error('Our Free Model server did not start within 20 seconds')
}

function ofmKey() {
  try { return JSON.parse(fs.readFileSync(OFM_SETTINGS, 'utf8')).forwardKey || '' } catch { return '' }
}

// ---------- storage ----------
async function readJson(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')) } catch { return fallback }
}
async function writeJson(file, value) {
  const tmp = file + '.' + process.pid + '.tmp'
  await fsp.writeFile(tmp, JSON.stringify(value, null, 1))
  await fsp.rename(tmp, file)
}
const validId = id => /^[a-z0-9-]{6,64}$/i.test(id)
const settingsFile = path.join(DATA, 'settings.json')
const memoryFile = path.join(DATA, 'memory.json')
const getSettings = () => readJson(settingsFile, {})

async function saveFile(name, buffer) {
  const safe = (name || 'file').replace(/[^\w.\- ]+/g, '_').replace(/\s+/g, '-').slice(-80) || 'file'
  const stored = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}-${safe}`
  await fsp.writeFile(path.join(FILES, stored), buffer)
  return { url: `/files/${encodeURIComponent(stored)}`, name: safe, size: buffer.length }
}

// ---------- image & video ----------
// The free image tier allows one image every ~45 s per computer: run requests one at a time and wait out the limit.
let imageChain = Promise.resolve()
let lastFreeImageAt = 0
const sleep = ms => new Promise(r => setTimeout(r, ms))
function freeImageQueue(doFetch) {
  const run = imageChain.then(async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = lastFreeImageAt + 46000 - Date.now()
      if (wait > 0) await sleep(wait)
      const res = await doFetch()
      lastFreeImageAt = Date.now()
      if (res.status !== 402 && res.status !== 429) return res
      const body = await res.text()
      const secs = +(body.match(/Retry after (\d+)/i) || [])[1]
      if (!secs && !/limit/i.test(body)) return new Response(body, { status: res.status })
      lastFreeImageAt = Date.now() - 46000 + ((secs || 45) + 1) * 1000
    }
    throw new Error('The free image service is busy. Try again in a minute.')
  })
  imageChain = run.catch(() => {})
  return run
}

async function generateImage({ prompt, width = 1024, height = 1024, model }) {
  if (!prompt) throw new Error('prompt is required')
  width = Math.min(Math.max(+width || 1024, 256), 2048); height = Math.min(Math.max(+height || 1024, 256), 2048)
  const settings = await getSettings()
  const seed = Math.floor(Math.random() * 1e9)
  let res
  if (settings.pollinationsKey) {
    const m = model || settings.imageModel || 'flux'
    res = await fetch(`https://gen.pollinations.ai/image/${encodeURIComponent(prompt)}?model=${encodeURIComponent(m)}&width=${width}&height=${height}&seed=${seed}&nologo=true`, {
      headers: { authorization: `Bearer ${settings.pollinationsKey}` }, signal: AbortSignal.timeout(180000),
    })
  } else {
    res = await freeImageQueue(() => fetch(`https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${width}&height=${height}&seed=${seed}&nologo=true`, {
      headers: { 'user-agent': UA }, signal: AbortSignal.timeout(180000),
    }))
  }
  const type = res.headers.get('content-type') || ''
  if (!res.ok || !type.startsWith('image/')) throw new Error(`Image service error (HTTP ${res.status}): ${(await res.text()).slice(0, 200)}`)
  const ext = type.includes('png') ? 'png' : type.includes('webp') ? 'webp' : 'jpg'
  const saved = await saveFile(`image-${prompt.slice(0, 30)}.${ext}`, Buffer.from(await res.arrayBuffer()))
  return { ...saved, prompt, width, height }
}

// Video generation has no free tier anywhere right now, so this needs a Pollinations key (Settings).
async function generateVideo({ prompt, model }) {
  if (!prompt) throw new Error('prompt is required')
  const settings = await getSettings()
  if (!settings.pollinationsKey) {
    throw new Error('Video generation needs a paid API key: every video model is paid-only. The user can add a Pollinations key in Settings. Meanwhile you can make a simple animated GIF with run_python (Pillow).')
  }
  const m = model || settings.videoModel || 'wan-2.6'
  const res = await fetch(`https://gen.pollinations.ai/image/${encodeURIComponent(prompt)}?model=${encodeURIComponent(m)}&nologo=true`, {
    headers: { authorization: `Bearer ${settings.pollinationsKey}` }, signal: AbortSignal.timeout(600000),
  })
  const type = res.headers.get('content-type') || ''
  if (!res.ok || !/video|octet-stream/.test(type)) throw new Error(`Video service error (HTTP ${res.status}): ${(await res.text()).slice(0, 300)}`)
  const saved = await saveFile(`video-${prompt.slice(0, 30)}.mp4`, Buffer.from(await res.arrayBuffer()))
  return { ...saved, prompt, model: m }
}

async function searchChats(q, max = 8) {
  q = (q || '').toLowerCase().trim()
  if (!q) throw new Error('query is required')
  const words = q.split(/\s+/)
  const hits = []
  for (const f of await fsp.readdir(CHATS)) {
    if (!f.endsWith('.json')) continue
    const chat = await readJson(path.join(CHATS, f), null)
    if (!chat?.messages) continue
    for (const m of chat.messages) {
      if (typeof m.content !== 'string' || !m.content) continue
      const low = m.content.toLowerCase()
      if (words.every(w => low.includes(w))) {
        const i = low.indexOf(words[0])
        hits.push({ chatId: chat.id, chatTitle: chat.title, role: m.role, date: chat.updatedAt, excerpt: m.content.slice(Math.max(0, i - 200), i + 400) })
      }
    }
  }
  hits.sort((a, b) => (b.date || 0) - (a.date || 0))
  return { query: q, results: hits.slice(0, max) }
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.json': 'application/json', '.csv': 'text/csv; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.pdf': 'application/pdf', '.zip': 'application/zip', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' }

function corsHeaders(req) {
  const origin = req.headers.origin
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return {}
  return {
    'access-control-allow-origin': origin, vary: 'Origin',
    'access-control-allow-headers': 'content-type, x-ofm-chat',
    'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'access-control-allow-private-network': 'true',
    'access-control-max-age': '600',
  }
}

function send(req, res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body)
  res.writeHead(status, { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...corsHeaders(req), ...(isBuf ? {} : { 'content-type': 'application/json' }), ...headers })
  res.end(isBuf ? body : JSON.stringify(body))
}

async function readBody(req, limit = 40 * 1024 * 1024) {
  const chunks = []; let size = 0
  for await (const c of req) { size += c.length; if (size > limit) throw Object.assign(new Error('Request too large'), { status: 413 }); chunks.push(c) }
  return Buffer.concat(chunks)
}
const readJsonBody = async req => { const b = (await readBody(req)).toString('utf8'); return b ? JSON.parse(b) : {} }

async function serveStatic(req, res, root, rel, extraHeaders = {}) {
  const file = path.resolve(root, '.' + path.posix.normalize('/' + rel))
  if (!file.startsWith(root + path.sep) && file !== root) return send(req, res, 404, { error: 'Not found' })
  try {
    const data = await fsp.readFile(file)
    send(req, res, 200, data, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', ...extraHeaders })
  } catch { send(req, res, 404, { error: 'Not found' }) }
}

// Relay model calls to Our Free Model, adding the key here so the browser never sees it.
async function proxyModel(req, res, p) {
  const body = req.method === 'GET' ? undefined : await readBody(req)
  const upstream = await fetch(`http://127.0.0.1:${OFM_PORT}${p}`, {
    method: req.method,
    headers: { 'content-type': req.headers['content-type'] || 'application/json', authorization: `Bearer ${ofmKey()}` },
    body,
  })
  res.writeHead(upstream.status, {
    'content-type': upstream.headers.get('content-type') || 'application/json',
    'cache-control': 'no-store', ...corsHeaders(req),
  })
  if (!upstream.body) return res.end()
  const stream = Readable.fromWeb(upstream.body)
  req.on('close', () => stream.destroy())
  stream.pipe(res)
}

const routes = {
  'GET /api/config': async () => ({ mode: 'pc', baseUrl: '/v1', dataDir: DATA }),
  'GET /api/chats': async () => {
    const list = []
    for (const f of await fsp.readdir(CHATS)) {
      if (!f.endsWith('.json')) continue
      const c = await readJson(path.join(CHATS, f), null)
      if (c) list.push({ id: c.id, title: c.title, updatedAt: c.updatedAt, pinned: !!c.pinned })
    }
    return list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  },
  'GET /api/memory': async () => readJson(memoryFile, []),
  'PUT /api/memory': async body => { if (!Array.isArray(body)) throw new Error('Expected a list'); await writeJson(memoryFile, body); return { ok: true } },
  'GET /api/settings': async () => readJson(settingsFile, {}),
  'PUT /api/settings': async body => { await writeJson(settingsFile, body || {}); return { ok: true } },
  'POST /api/tools/search': async b => webSearch(b.query, b.max, { tavilyKey: (await getSettings()).tavilyKey }),
  'POST /api/tools/fetch': async b => fetchPage(b.url, b.maxChars),
  'POST /api/tools/image': async b => generateImage(b),
  'POST /api/tools/video': async b => generateVideo(b),
  'POST /api/tools/search-chats': async b => searchChats(b.query),
  'POST /api/files': async b => {
    if (!b.name) throw new Error('name is required')
    const buf = b.base64 != null ? Buffer.from(b.base64, 'base64') : Buffer.from(String(b.content ?? ''), 'utf8')
    return saveFile(b.name, buf)
  },
}

const allowedHosts = new Set([`127.0.0.1:${CHAT_PORT}`, `localhost:${CHAT_PORT}`])

async function handle(req, res) {
  // Block DNS-rebinding: only answer requests addressed to this machine.
  if (!allowedHosts.has(req.headers.host)) return send(req, res, 403, { error: 'Forbidden host' })
  const url = new URL(req.url, `http://${req.headers.host}`)
  const p = url.pathname
  if (req.method === 'OPTIONS') return send(req, res, 204, Buffer.alloc(0))

  if (p.startsWith('/api/') || p.startsWith('/v1/')) {
    // Custom header forces a CORS preflight, so only this app (and your hosted copy) can call these endpoints.
    if (req.headers['x-ofm-chat'] !== '1') return send(req, res, 403, { error: 'Missing app header' })
    if (req.headers.origin && !ALLOWED_ORIGINS.has(req.headers.origin) && !allowedHosts.has(req.headers.origin.replace(/^https?:\/\//, ''))) {
      return send(req, res, 403, { error: 'Origin not allowed' })
    }
    try {
      if (p.startsWith('/v1/')) return await proxyModel(req, res, p)
      const chatMatch = p.match(/^\/api\/chats\/([^/]+)$/)
      if (chatMatch) {
        const id = chatMatch[1]
        if (!validId(id)) return send(req, res, 400, { error: 'Bad chat id' })
        const file = path.join(CHATS, id + '.json')
        if (req.method === 'GET') { const c = await readJson(file, null); return c ? send(req, res, 200, c) : send(req, res, 404, { error: 'Chat not found' }) }
        if (req.method === 'PUT') { const body = await readJsonBody(req); await writeJson(file, { ...body, id }); return send(req, res, 200, { ok: true }) }
        if (req.method === 'DELETE') { await fsp.rm(file, { force: true }); return send(req, res, 200, { ok: true }) }
      }
      const route = routes[`${req.method} ${p}`]
      if (!route) return send(req, res, 404, { error: 'Not found' })
      const body = req.method === 'GET' ? {} : await readJsonBody(req)
      return send(req, res, 200, await route(body))
    } catch (e) {
      if (res.headersSent) return res.end()
      return send(req, res, e.status || 500, { error: e.message || String(e) })
    }
  }

  if (p.startsWith('/files/')) {
    // Generated files are served as downloads-or-media only, never as pages that could run scripts.
    return serveStatic(req, res, FILES, decodeURIComponent(p.slice(7)), { 'content-security-policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox", 'cross-origin-resource-policy': 'cross-origin' })
  }
  if (req.method !== 'GET') return send(req, res, 405, { error: 'Method not allowed' })
  return serveStatic(req, res, PUBLIC, p === '/' ? 'index.html' : p)
}

await ensureOfm()

http.createServer((req, res) => { handle(req, res).catch(e => { try { send(req, res, 500, { error: e.message }) } catch { res.end() } }) })
  .listen(CHAT_PORT, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${CHAT_PORT}`
    console.log(`\nSharan's LLM: ${url}\nYour chats, memory and files are saved in: ${DATA}\nPress Ctrl+C to stop.\n`)
    if (!process.env.NO_OPEN && !process.argv.includes('--no-open')) {
      const opener = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
        : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]]
      spawn(opener[0], opener[1], { stdio: 'ignore', detached: true }).unref()
    }
  })
