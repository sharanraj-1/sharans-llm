import { api, detectMode, mode, fileUrl, modelEndpoint, pcPreference, setPcPreference } from './api.js'
import { streamChat, parseArgs, listModels, complete } from './llm.js'
import { TOOL_DEFS, runTool, resolveTool, toolLabel, warmPython } from './tools.js'
import { readFile, fmtSize } from './attachments.js'
import { renderMarkdown, enhance, escapeHtml } from './markdown.js'

const $ = id => document.getElementById(id)
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue
    if (k === 'class') el.className = v
    else if (k === 'html') el.innerHTML = v
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else el.setAttribute(k, v === true ? '' : v)
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid)
  return el
}
const icon = d => h('span', { html: `<svg viewBox="0 0 24 24">${d}</svg>` }).firstChild
const ICONS = {
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
  check: '<path d="M5 12l5 5L20 7"/>',
  speak: '<path d="M11 5L6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1"/>',
  redo: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"/>',
  edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="M21 15l-5-5L5 21"/>',
  video: '<rect x="2" y="6" width="14" height="12" rx="2"/><path d="M16 10l6-4v12l-6-4z"/>',
  code: '<path d="M16 18l6-6-6-6M8 6l-6 6 6 6"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
  brain: '<path d="M12 3a7 7 0 0 0-4 12.7V19h8v-3.3A7 7 0 0 0 12 3zM9 22h6"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
}
const TOOL_ICON = { web_search: 'search', fetch_webpage: 'globe', generate_image: 'image', generate_video: 'video', run_python: 'code', create_file: 'file', save_memory: 'brain', delete_memory: 'brain', search_past_chats: 'search' }

ICONS.send = '<path d="M12 19V5M5 12l7-7 7 7"/>'
ICONS.chart = '<path d="M3 3v18h18M7 15l4-4 3 3 5-6"/>'

// ---------- state ----------
let cfg = null
let endpoint = null
let models = []
let settings = { toolsOn: true, memoryOn: true }
let memory = []
let chatList = []
let chat = null
let controller = null
let pending = []
let loadingCount = 0
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v) } catch { return d } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)) } catch {} },
}

function toast(text, err = false, ms = 5000) {
  const el = h('div', { class: 'toast' + (err ? ' err' : '') }, text)
  $('toasts').append(el)
  setTimeout(() => el.remove(), ms)
}
function setStatus(state, text) { $('dot').className = 'dot ' + (state || ''); $('statusText').textContent = text; $('modePill').title = text }
const readyText = () => mode === 'cloud' ? 'Live · cloud model' : `Live on Sharan's PC · ${models.length} models`
const newId = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)

// ---------- models ----------
const AUTO_ORDER = ['kilo-auto/free', 'nvidia/nemotron-3-ultra-550b-a55b:free', 'deepseek-v4.1-flash-free', 'openrouter/free', 'big-pickle', 'nvidia/nemotron-3.5-super-vl:free', 'nemotron-3.5-super-vl-free']
const isVision = id => /vl|omni|vision/i.test(id)

function candidateModels() {
  const chosen = $('model').value
  if (chosen !== 'auto') return [chosen]
  const usable = models.filter(m => !m.startsWith('combo:'))
  let order = [...AUTO_ORDER.filter(m => usable.includes(m)), ...usable.filter(m => !AUTO_ORDER.includes(m))]
  const hasImages = chat.messages.some(m => m.files?.some(f => f.kind === 'image'))
  if (hasImages) order = [...order.filter(isVision), ...order.filter(m => !isVision(m))]
  return order.slice(0, 6)
}

async function loadModels() {
  try {
    models = mode === 'cloud' ? ['openai-fast'] : await listModels(endpoint)
    const saved = store.get('ofm.model', 'auto')
    $('model').innerHTML = ''
    $('model').append(h('option', { value: 'auto' }, 'Auto (best available)'), ...models.map(id => h('option', { value: id }, id)))
    $('model').value = saved === 'auto' || models.includes(saved) ? saved : 'auto'
    setStatus('ok', readyText())
  } catch (e) {
    setStatus('bad', 'Model server offline')
    toast('Can\'t reach the model server. Restart start.mjs, then reload.', true, 10000)
  }
}

// ---------- system prompt ----------
function systemPrompt() {
  const now = new Date()
  const lines = [
    'You are Sharan\'s LLM, a capable, friendly AI assistant. Sharan Raj designed and built this app (a personal AI workspace with tools, memory and multiple chats). If asked who made you, say Sharan built this app on top of free frontier models.',
    `Current date and time: ${now.toLocaleString('en-IN', { dateStyle: 'full', timeStyle: 'short' })} (${Intl.DateTimeFormat().resolvedOptions().timeZone}).`,
    'Format answers in Markdown. Use tables, lists and code blocks when helpful. Write maths in LaTeX with \\( \\) or $$ $$.',
  ]
  if (settings.userName) lines.push(`The user's name is ${settings.userName}.`)
  if (settings.instructions) lines.push(`The user's custom instructions (follow them):\n${settings.instructions}`)
  if (settings.toolsOn) {
    lines.push([
      'You have tools. Use them whenever they give a better answer than guessing:',
      '- web_search / fetch_webpage for anything current, factual, or that you are unsure of. Cite sources as markdown links.',
      '- generate_image when the user wants a picture, drawing, logo, poster, etc. Never claim to have made an image without calling it.',
      '- generate_video for video requests (may need a key; fall back to an animated GIF via run_python).',
      '- run_python for calculations, data analysis, charts, reading attached spreadsheets/files, and producing Excel/Word/PDF/CSV/image files.',
      '- create_file for text-based files the user wants to download.',
      '- search_past_chats when the user refers to an earlier conversation.',
      'Images, charts, videos and files produced by tools are shown to the user automatically: never write markdown image links, file paths or URLs for them.',
      'For big tasks, work step by step and call several tools in a row. After tools finish, give a clear final answer.',
    ].join('\n'))
  }
  if (settings.memoryOn) {
    if (memory.length) lines.push('What you remember about the user from earlier chats:\n' + memory.map(m => `- [${m.id}] ${m.text}`).join('\n'))
    else lines.push('You have no saved memories about the user yet.')
    if (settings.toolsOn) lines.push('When the user asks you to remember something, or shares a lasting fact about themselves (name, studies, job, preferences, goals, ongoing projects), call save_memory. Do not save trivial or temporary details. If a memory becomes wrong, call delete_memory.')
  }
  return lines.join('\n\n')
}

// ---------- API message building ----------
function userToApi(m) {
  if (!m.files?.length) return { role: 'user', content: m.content }
  let text = m.content || ''
  for (const f of m.files) {
    if (f.kind === 'text') text += `\n\n[Attached file: ${f.name}${f.truncated ? ' (truncated)' : ''}${f.base64 ? `, also available to run_python at /input/${f.name}` : ''}]\n\`\`\`\n${f.text}\n\`\`\``
    if (f.kind === 'binary') text += `\n\n[Attached file: ${f.name} (${fmtSize(f.size)}). It is a binary file: open it with run_python at /input/${f.name}]`
  }
  const images = m.files.filter(f => f.kind === 'image' && f.dataUrl)
  if (!images.length) return { role: 'user', content: text.trim() }
  return { role: 'user', content: [{ type: 'text', text: text.trim() || 'Please look at the attached image.' }, ...images.map(f => ({ type: 'image_url', image_url: { url: f.dataUrl } }))] }
}

function buildApiMessages() {
  let msgs = chat.messages.filter(m => m.role !== 'error' && !m.running)
  // Keep the request a sensible size: the last ~60 messages, starting at a user message.
  if (msgs.length > 60) {
    let start = msgs.length - 60
    while (start < msgs.length && msgs[start].role !== 'user') start++
    msgs = msgs.slice(start)
  }
  const out = [{ role: 'system', content: systemPrompt() }]
  const lastIndex = msgs.length - 1
  msgs.forEach((m, i) => {
    if (m.role === 'user') out.push(userToApi(m))
    else if (m.role === 'assistant') {
      if (!m.content && !m.tool_calls?.length) return
      const a = { role: 'assistant', content: m.content || '' }
      if (m.tool_calls?.length) {
        a.tool_calls = m.tool_calls
        out.push(a)
        // Every tool call needs a result, even if it was cancelled.
        for (const tc of m.tool_calls) {
          const r = msgs.find(x => x.role === 'tool' && x.tool_call_id === tc.id && !x.running)
          const content = r ? r.content : '(cancelled)'
          out.push({ role: 'tool', tool_call_id: tc.id, content: i < lastIndex - 6 && content.length > 6000 ? content.slice(0, 6000) + '…(cut)' : content })
        }
        return
      }
      out.push(a)
    }
  })
  return out
}

// ---------- rendering ----------
function mediaFor(display) {
  const frag = []
  if (display?.images?.length) {
    frag.push(h('div', { class: 'media' }, display.images.map(img => h('img', { src: fileUrl(img.url), alt: img.prompt || 'Generated image', loading: 'lazy', onclick: () => lightbox(fileUrl(img.url)) }))))
  }
  if (display?.videos?.length) {
    frag.push(h('div', { class: 'media' }, display.videos.map(v => h('video', { src: fileUrl(v.url), controls: true, playsinline: true }))))
  }
  if (display?.files?.length) {
    frag.push(h('div', { class: 'file-links' }, display.files.map(f =>
      h('a', { class: 'file-link', href: fileUrl(f.url), download: f.name }, icon(ICONS.download), f.name, h('small', {}, fmtSize(f.size || 0))))))
  }
  return frag
}

function toolCard(tc, result) {
  const name = tc.function.name
  const args = parseArgs(tc.function.arguments)
  const running = !result || result.running
  const failed = result?.error
  const card = h('details', { class: 'tool' + (failed ? ' error' : '') },
    h('summary', {},
      running ? h('span', { class: 'spin' }) : icon(ICONS[TOOL_ICON[name]] || ICONS.code),
      h('span', { class: 'label' }, toolLabel(name, args)),
      h('span', { class: 'state' }, running ? (result?.progress || 'working…') : failed ? 'failed' : result?.display?.note || 'done')))
  const detail = h('div', { class: 'detail' })
  const d = result?.display || {}
  if (d.sources?.length) detail.append(h('ol', { class: 'sources' }, d.sources.map(s => h('li', {}, h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, s.title || s.url)))))
  if (name === 'run_python' && args.code) detail.append(h('div', { class: 'muted' }, 'Code'), h('pre', {}, args.code))
  if (d.output) detail.append(h('div', { class: 'muted' }, 'Output'), h('pre', {}, d.output))
  if (failed && !d.output) detail.append(h('pre', {}, result.content))
  if (!detail.childNodes.length && !running) detail.append(h('pre', {}, name === 'create_file' ? (args.content || '').slice(0, 3000) : JSON.stringify(args, null, 2)))
  card.append(detail)
  return [card, ...(result && !running ? mediaFor(d) : [])]
}

// Group messages into user bubbles and assistant blocks (assistant + its tool results until the next user message).
function groups() {
  const out = []
  chat.messages.forEach((m, i) => {
    if (m.role === 'user' || m.role === 'error') out.push({ kind: m.role, start: i, msgs: [m] })
    else {
      const last = out[out.length - 1]
      if (last?.kind === 'assistant') last.msgs.push(m)
      else out.push({ kind: 'assistant', start: i, msgs: [m] })
    }
  })
  return out
}

function renderUser(m, idx) {
  const files = m.files?.length ? h('div', { class: 'files' }, m.files.map(f => f.kind === 'image' && f.dataUrl
    ? h('img', { src: f.dataUrl, alt: f.name, onclick: () => lightbox(f.dataUrl) })
    : h('span', { class: 'chip' }, h('span', { class: 'name', title: f.name }, f.name), h('span', { class: 'size' }, fmtSize(f.size))))) : null
  return h('div', { class: 'msg user' }, files, m.content ? h('div', { class: 'bubble' }, m.content) : null,
    h('div', { class: 'meta' },
      h('button', { type: 'button', title: 'Edit and resend', onclick: () => editMessage(idx) }, icon(ICONS.edit)),
      copyBtn(() => m.content)))
}

function copyBtn(getText) {
  const b = h('button', { type: 'button', title: 'Copy' }, icon(ICONS.copy))
  b.onclick = () => { navigator.clipboard.writeText(getText()); b.replaceChildren(icon(ICONS.check)); setTimeout(() => b.replaceChildren(icon(ICONS.copy)), 1200) }
  return b
}

function renderAssistant(g, isLast, streaming) {
  const wrap = h('div', { class: 'msg assistant' }, h('img', { class: 'avatar', src: 'logo.svg', alt: '' }))
  const el = h('div', { class: 'content' })
  wrap.append(el)
  const results = new Map(g.msgs.filter(m => m.role === 'tool').map(m => [m.tool_call_id, m]))
  let finalText = ''
  for (const m of g.msgs) {
    if (m.role !== 'assistant') continue
    if (m.reasoning) {
      const open = streaming && !m.content && !m.tool_calls
      el.append(h('details', { class: 'thinking', open }, h('summary', {}, 'Thinking'), h('div', {}, m.reasoning)))
    }
    if (m.content) {
      const body = h('div', { class: 'body', html: renderMarkdown(m.content) })
      enhance(body)
      el.append(body)
      finalText = m.content
    }
    for (const tc of m.tool_calls || m.pendingTools || []) {
      if (!tc.function?.name) continue
      el.append(...toolCard({ ...tc, function: { ...tc.function, name: resolveTool(tc.function.name) } }, m.tool_calls ? results.get(tc.id) || { running: true } : { running: true, progress: 'preparing…' }))
    }
  }
  if (streaming) {
    const last = el.lastElementChild
    if (!last) el.append(h('div', { class: 'typing', 'aria-label': 'Thinking' }, h('i'), h('i'), h('i')))
    else if (last.classList.contains('body')) last.classList.add('cursor')
    return wrap
  }
  const meta = g.msgs.findLast(m => m.meta)?.meta
  el.append(h('div', { class: 'meta' },
    meta ? h('span', { class: 'info' }, [meta.model, meta.secs && meta.secs + 's', meta.tokens && meta.tokens + ' tokens'].filter(Boolean).join(' · ')) : null,
    finalText ? copyBtn(() => g.msgs.filter(m => m.role === 'assistant' && m.content).map(m => m.content).join('\n\n')) : null,
    finalText ? speakBtn(finalText) : null,
    isLast ? h('button', { type: 'button', title: 'Regenerate', onclick: () => regenerate() }, icon(ICONS.redo)) : null))
  return wrap
}

function speakBtn(text) {
  if (!('speechSynthesis' in window)) return null
  const b = h('button', { type: 'button', title: 'Read aloud' }, icon(ICONS.speak))
  b.onclick = () => {
    if (speechSynthesis.speaking) { speechSynthesis.cancel(); b.replaceChildren(icon(ICONS.speak)); return }
    const plain = text.replace(/```[\s\S]*?```/g, ' (code) ').replace(/[#*_`>|]/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    const u = new SpeechSynthesisUtterance(plain)
    u.onend = u.onerror = () => b.replaceChildren(icon(ICONS.speak))
    speechSynthesis.speak(u); b.replaceChildren(icon(ICONS.stop))
  }
  return b
}

function renderError(m, isLast) {
  return h('div', { class: 'msg' }, h('div', { class: 'error-box' }, m.content),
    isLast ? h('div', { class: 'meta' }, h('button', { type: 'button', title: 'Retry', onclick: () => regenerate() }, icon(ICONS.redo), ' Retry')) : null)
}

function welcome() {
  const ideas = [
    ['image', 'Create an image', 'A cosy Mumbai street café at dusk, in watercolour', 'Generate an image of a cosy Mumbai street café at dusk, watercolour style'],
    ['globe', 'Research the web', 'Explain a topic with sources', 'Search the web and explain what the Reserve Bank of India repo rate is and why it matters, with sources.'],
    ['chart', 'Analyse data', 'Build a chart and an Excel file', 'Use Python to create sample monthly sales data for 12 months, plot it as a chart, and save it as an Excel file I can download.'],
    ['file', 'Make a document', 'A one-page study plan as a PDF', 'Make me a one-week study plan for a statistics exam and give it to me as a PDF.'],
  ]
  return h('div', { class: 'welcome' },
    h('img', { class: 'logo-lg', src: 'logo.svg', alt: '' }),
    h('h2', {}, settings.userName ? `Hi ${settings.userName}, what are we building today?` : 'What are we building today?'),
    h('p', { class: 'brief' }, 'Sharan\'s LLM is a personal AI workspace. It researches the web, creates images, runs Python on your data, writes Excel, Word and PDF files, and remembers what matters across chats.'),
    h('div', { class: 'caps' }, h('span', { class: 'gold' }, '⚡ 1.5B tokens'), ['Web search', 'Image generation', 'Python sandbox', 'File creation', 'Memory', 'Multi-chat'].map(c => h('span', {}, c))),
    h('div', { class: 'suggestions' }, ideas.map(([ic, t, s, prompt]) => h('button', { type: 'button', onclick: () => { $('input').value = prompt; submit() } },
      h('span', { class: 'ico' }, icon(ICONS[ic])), h('span', {}, h('b', {}, t), h('span', { class: 's' }, s))))))
}

function renderThread() {
  const t = $('thread')
  t.replaceChildren()
  if (!chat.messages.length) { t.append(welcome()); return }
  const gs = groups()
  gs.forEach((g, i) => {
    const isLast = i === gs.length - 1
    if (g.kind === 'user') t.append(renderUser(g.msgs[0], g.start))
    else if (g.kind === 'error') t.append(renderError(g.msgs[0], isLast))
    else t.append(renderAssistant(g, isLast, isLast && !!controller))
  })
}

let renderQueued = false
function renderLive() {
  if (renderQueued) return
  renderQueued = true
  requestAnimationFrame(() => {
    renderQueued = false
    const s = $('scroller')
    const nearBottom = s.scrollHeight - s.scrollTop - s.clientHeight < 120
    const gs = groups()
    const g = gs[gs.length - 1]
    const t = $('thread')
    const el = g.kind === 'assistant' ? renderAssistant(g, true, !!controller) : g.kind === 'user' ? renderUser(g.msgs[0], g.start) : renderError(g.msgs[0], true)
    if (t.childElementCount === gs.length) t.lastElementChild.replaceWith(el)
    else renderThread()
    if (nearBottom) s.scrollTop = s.scrollHeight
  })
}
const scrollDown = () => { const s = $('scroller'); s.scrollTop = s.scrollHeight }

function lightbox(src) {
  const el = h('div', { class: 'lightbox', onclick: () => el.remove() }, h('img', { src }))
  document.body.append(el)
}

// ---------- sidebar ----------
function dayGroup(ts) {
  const d = new Date(ts), now = new Date()
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (ts >= start) return 'Today'
  if (ts >= start - 864e5) return 'Yesterday'
  if (ts >= start - 7 * 864e5) return 'Previous 7 days'
  if (ts >= start - 30 * 864e5) return 'Previous 30 days'
  return d.toLocaleString('en', { month: 'long', year: 'numeric' })
}

let searchHits = null
function renderSidebar() {
  const q = $('chatSearch').value.trim().toLowerCase()
  const nav = $('chatList')
  nav.replaceChildren()
  let list = chatList
  if (q) list = chatList.filter(c => (c.title || '').toLowerCase().includes(q) || searchHits?.has(c.id))
  if (!list.length) { nav.append(h('div', { class: 'chat-group' }, q ? 'No matching chats' : 'No chats yet')); return }
  let group = ''
  for (const c of list) {
    const g = dayGroup(c.updatedAt || 0)
    if (g !== group) { group = g; nav.append(h('div', { class: 'chat-group' }, g)) }
    const item = h('div', { class: 'chat-item' + (chat?.id === c.id ? ' active' : '') },
      h('a', { href: '#chat=' + c.id, title: c.title, onclick: e => { e.preventDefault(); openChat(c.id) } }, c.title || 'Untitled'),
      h('span', { class: 'acts' },
        h('button', { type: 'button', title: 'Rename', onclick: () => renameChat(c, item) }, icon(ICONS.edit)),
        h('button', { type: 'button', title: 'Delete', onclick: () => deleteChat(c) }, icon(ICONS.trash))))
    nav.append(item)
  }
}

let searchTimer
$('chatSearch').addEventListener('input', () => {
  renderSidebar()
  clearTimeout(searchTimer)
  const q = $('chatSearch').value.trim()
  if (q.length < 3) { searchHits = null; return }
  searchTimer = setTimeout(async () => {
    try { searchHits = new Set((await api.searchChats(q)).results.map(r => r.chatId)); renderSidebar() } catch {}
  }, 300)
})

async function refreshChatList() { try { chatList = await api.listChats() } catch {} renderSidebar() }

function renameChat(c, item) {
  const input = h('input', { value: c.title || '' })
  item.replaceChildren(input)
  input.focus(); input.select()
  const done = async save => {
    const title = input.value.trim()
    if (save && title && title !== c.title) {
      try {
        const full = chat?.id === c.id ? chat : await api.getChat(c.id)
        full.title = title
        await api.saveChat(full)
        if (chat?.id === c.id) $('chatTitle').textContent = title
      } catch (e) { toast('Rename failed: ' + e.message, true) }
    }
    refreshChatList()
  }
  input.addEventListener('keydown', e => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false) })
  input.addEventListener('blur', () => done(true))
}

async function deleteChat(c) {
  if (!confirm(`Delete "${c.title}"? This can't be undone.`)) return
  try {
    await api.deleteChat(c.id)
    if (chat?.id === c.id) newChat()
    refreshChatList()
  } catch (e) { toast('Delete failed: ' + e.message, true) }
}

function closeSidebarMobile() { $('app').classList.remove('side-open') }

// ---------- chats ----------
function newChat() {
  if (controller) controller.abort()
  chat = { id: newId(), title: 'New chat', createdAt: Date.now(), updatedAt: Date.now(), messages: [] }
  pending = []; renderChips()
  $('chatTitle').textContent = 'New chat'
  history.replaceState(null, '', location.pathname)
  store.set('ofm.lastChat', null)
  renderThread(); renderSidebar(); closeSidebarMobile()
  $('input').focus()
}

async function openChat(id) {
  if (controller) controller.abort()
  try {
    chat = await api.getChat(id)
    chat.messages ||= []
    chat.messages = chat.messages.filter(m => !m.running)
  } catch { toast('Couldn\'t open that chat', true); return newChat() }
  $('chatTitle').textContent = chat.title || 'Chat'
  history.replaceState(null, '', '#chat=' + id)
  store.set('ofm.lastChat', id)
  pending = []; renderChips()
  renderThread(); renderSidebar(); closeSidebarMobile(); scrollDown()
  if (chat.title === 'New chat' && chat.messages.some(m => m.role === 'assistant')) autoTitle()
}

async function saveChat() {
  chat.updatedAt = Date.now()
  const clean = { ...chat, messages: chat.messages.map(({ pendingTools, running, progress, ...m }) => m) }
  try {
    await api.saveChat(clean)
    if (!chatList.some(c => c.id === chat.id)) { history.replaceState(null, '', '#chat=' + chat.id); store.set('ofm.lastChat', chat.id) }
    await refreshChatList()
  } catch (e) { toast('Couldn\'t save chat: ' + e.message, true) }
}

async function autoTitle() {
  if (chat.title !== 'New chat') return
  const first = chat.messages.find(m => m.role === 'user')
  chat.title = (first?.content || first?.files?.[0]?.name || 'New chat').replace(/\s+/g, ' ').slice(0, 48)
  $('chatTitle').textContent = chat.title
  const target = chat
  try {
    const answer = chat.messages.find(m => m.role === 'assistant' && m.content)?.content || ''
    const j = await complete(endpoint, { model: mode === 'cloud' ? 'openai-fast' : 'kilo-auto/free', max_tokens: 400, messages: [
      { role: 'system', content: 'Write a short title (3 to 6 words) for this conversation. Reply with the title only: no quotes, no punctuation at the end.' },
      { role: 'user', content: `User: ${(first?.content || '').slice(0, 600)}\nAssistant: ${answer.slice(0, 600)}` },
    ] }, AbortSignal.timeout(30000))
    const title = j.choices?.[0]?.message?.content?.trim().replace(/^["'#*\s]+|["'.\s]+$/g, '').split('\n')[0]
    if (title && title.length < 70) {
      target.title = title
      if (chat === target) $('chatTitle').textContent = title
      if (!controller || chat !== target) await api.saveChat(target)
    }
  } catch {}
  refreshChatList()
}

// ---------- the assistant turn ----------
function setBusy(busy) {
  $('send').replaceChildren(icon(busy ? ICONS.stop : ICONS.send))
  $('send').setAttribute('aria-label', busy ? 'Stop' : 'Send')
  $('send').dataset.busy = busy ? '1' : ''
  $('send').classList.toggle('stop', busy)
}

async function runAssistant() {
  controller = new AbortController()
  const signal = controller.signal
  setBusy(true)
  const started = performance.now()
  const candidates = candidateModels()
  let modelIdx = 0, tokens = 0, usedModel = candidates[0]
  const useTools = settings.toolsOn
  let lastAssistant = null
  try {
    for (let step = 0; step < 12; step++) {
      const msg = { role: 'assistant', content: '', reasoning: '' }
      chat.messages.push(msg); lastAssistant = msg
      renderLive()
      let out, tools = useTools ? TOOL_DEFS : undefined
      for (;;) {
        const model = candidates[modelIdx]
        try {
          out = await streamChat({
            endpoint, model, tools, signal, messages: buildApiMessages().filter(x => x !== msg),
            onDelta: o => { msg.content = o.content; msg.reasoning = o.reasoning; msg.pendingTools = o.toolCalls.filter(Boolean); renderLive() },
          })
          usedModel = model
          break
        } catch (e) {
          if (e.name === 'AbortError') throw e
          if (msg.content) throw e
          msg.reasoning = ''; delete msg.pendingTools
          if (tools && /tool|function/i.test(e.message) && !/limit|quota|rate/i.test(e.message)) { tools = undefined; continue }
          if (modelIdx < candidates.length - 1) {
            modelIdx++
            setStatus('', `${model} unavailable, trying ${candidates[modelIdx]}…`)
            continue
          }
          throw e
        }
      }
      setStatus('ok', readyText())
      msg.content = out.content; msg.reasoning = out.reasoning; delete msg.pendingTools
      if (out.usage?.total_tokens) tokens += out.usage.total_tokens
      if (!out.toolCalls.length || !tools) {
        if (!msg.content) {
          if (msg.reasoning) msg.content = '_(The model only produced reasoning, no answer. Try again or pick another model.)_'
          else throw new Error('The model returned an empty reply. Try again or pick another model.')
        }
        break
      }
      msg.tool_calls = out.toolCalls.map(tc => ({ id: tc.id, type: 'function', function: { name: resolveTool(tc.function.name), arguments: tc.function.arguments || '{}' } }))
      renderLive()
      for (const tc of msg.tool_calls) {
        const toolMsg = { role: 'tool', tool_call_id: tc.id, name: tc.function.name, content: '', running: true, display: {} }
        chat.messages.push(toolMsg)
        renderLive()
        try {
          const r = await runTool(tc.function.name, parseArgs(tc.function.arguments), {
            signal, messages: chat.messages,
            memory: { onChange: list => { memory = list; renderMemoryCount() } },
            onProgress: p => { toolMsg.progress = p; renderLive() },
          })
          toolMsg.content = r.content; toolMsg.display = r.display || {}; if (r.error) toolMsg.error = true
        } catch (e) {
          if (signal.aborted) { chat.messages.pop(); throw Object.assign(new Error('Stopped'), { name: 'AbortError' }) }
          toolMsg.content = 'Error: ' + e.message; toolMsg.error = true; toolMsg.display = {}
        }
        delete toolMsg.running; delete toolMsg.progress
        renderLive()
      }
      await saveChat()
      if (step === 11) chat.messages.push({ role: 'assistant', content: '_(Stopped after 12 tool steps. Say "continue" to keep going.)_' })
    }
    if (lastAssistant) lastAssistant.meta = { model: usedModel, secs: ((performance.now() - started) / 1000).toFixed(1), tokens: tokens || undefined }
  } catch (e) {
    const last = chat.messages[chat.messages.length - 1]
    if (last?.role === 'assistant' && !last.content && !last.tool_calls) chat.messages.pop()
    else if (last?.role === 'assistant') delete last.pendingTools
    if (e.name !== 'AbortError') chat.messages.push({ role: 'error', content: e.message })
    else if (lastAssistant && chat.messages.includes(lastAssistant)) lastAssistant.meta = { model: usedModel + ' · stopped' }
  } finally {
    controller = null
    setBusy(false)
    setStatus(models.length ? 'ok' : 'bad', models.length ? readyText() : 'Model server offline')
    renderThread()
    await saveChat()
    autoTitle()
  }
}

async function submit() {
  if (controller) { controller.abort(); return }
  const text = $('input').value.trim()
  if (loadingCount) { toast('Still reading your files, one moment…'); return }
  if (!text && !pending.length) return
  if (!endpoint) { toast('Not connected to the model server', true); return }
  const files = pending; pending = []; renderChips()
  $('input').value = ''; autosize()
  chat.messages = chat.messages.filter(m => m.role !== 'error')
  chat.messages.push(files.length ? { role: 'user', content: text, files } : { role: 'user', content: text })
  renderThread(); scrollDown()
  if (/python|chart|plot|excel|xlsx|csv|data|analy|calculat/i.test(text) || files.length) warmPython()
  await runAssistant()
}

function regenerate() {
  if (controller) return
  let i = chat.messages.length - 1
  while (i >= 0 && chat.messages[i].role !== 'user') i--
  if (i < 0) return
  chat.messages = chat.messages.slice(0, i + 1)
  renderThread()
  runAssistant()
}

function editMessage(idx) {
  if (controller) return
  const m = chat.messages[idx]
  if (!confirm('Edit this message? Everything after it in this chat will be removed.')) return
  chat.messages = chat.messages.slice(0, idx)
  $('input').value = m.content || ''
  pending = m.files || []
  renderChips(); renderThread(); autosize(); $('input').focus()
}

// ---------- attachments ----------
function renderChips() {
  const box = $('chips'); box.replaceChildren()
  pending.forEach((f, i) => {
    box.append(h('span', { class: 'chip' + (f.loading ? ' loading' : '') },
      f.kind === 'image' && f.dataUrl ? h('img', { src: f.dataUrl, alt: '' }) : null,
      h('span', { class: 'name', title: f.name }, f.loading ? f.name + ' (reading…)' : f.name),
      h('span', { class: 'size' }, fmtSize(f.size) + (f.truncated ? ' · cut to fit' : '')),
      f.loading ? null : h('button', { type: 'button', title: 'Remove', 'aria-label': 'Remove ' + f.name, onclick: () => { pending.splice(i, 1); renderChips() } }, '×')))
  })
}

async function addFiles(fileList) {
  for (const file of fileList) {
    const ph = { name: file.name || 'pasted-image.png', size: file.size, loading: true }
    pending.push(ph); loadingCount++; renderChips()
    try { pending[pending.indexOf(ph)] = await readFile(file) }
    catch (e) { pending.splice(pending.indexOf(ph), 1); toast(`${ph.name}: ${e.message}`, true) }
    finally { loadingCount--; renderChips() }
  }
}

// ---------- memory & settings dialogs ----------
function renderMemoryCount() { $('memCount').textContent = memory.length || '' }
function renderMemoryList() {
  const ul = $('memList'); ul.replaceChildren()
  if (!memory.length) { ul.append(h('li', { class: 'empty' }, 'Nothing remembered yet.')); return }
  for (const m of memory) {
    ul.append(h('li', {}, h('span', {}, m.text), h('small', {}, new Date(m.createdAt || Date.now()).toLocaleDateString()),
      h('button', { class: 'icon-btn', type: 'button', title: 'Forget', onclick: async () => {
        memory = memory.filter(x => x.id !== m.id); await api.saveMemory(memory); renderMemoryList(); renderMemoryCount()
      } }, icon(ICONS.trash))))
  }
}
$('openMemory').onclick = async () => { try { memory = await api.getMemory() } catch {} renderMemoryList(); $('memoryDialog').showModal() }
$('memAdd').onsubmit = async e => {
  e.preventDefault()
  const text = $('memInput').value.trim()
  if (!text) return
  const id = 'm' + (memory.reduce((n, m) => Math.max(n, +m.id.slice(1) || 0), 0) + 1)
  memory.push({ id, text, createdAt: Date.now() })
  await api.saveMemory(memory)
  $('memInput').value = ''; renderMemoryList(); renderMemoryCount()
}

$('openSettings').onclick = () => {
  const f = $('settingsForm')
  for (const el of f.elements) {
    if (!el.name) continue
    if (el.type === 'checkbox') el.checked = !!settings[el.name]
    else el.value = settings[el.name] || ''
  }
  $('dataDir').textContent = mode === 'cloud'
    ? 'Your chats, memory and settings are saved only in this browser.'
    : cfg?.dataDir ? `Chats, memory and generated files are saved in ${cfg.dataDir}` : ''
  $('usePcRow').hidden = mode === 'pc'
  $('usePc').checked = pcPreference()
  $('settingsDialog').showModal()
}
$('settingsForm').onsubmit = async e => {
  e.preventDefault()
  const next = { ...settings }
  for (const el of e.target.elements) {
    if (!el.name) continue
    next[el.name] = el.type === 'checkbox' ? el.checked : el.value.trim()
  }
  const pcChanged = mode !== 'pc' && $('usePc').checked !== pcPreference()
  try {
    await api.saveSettings(next); settings = next; $('settingsDialog').close(); toast('Settings saved')
    if (pcChanged) { setPcPreference($('usePc').checked); location.reload(); return }
    if (!chat.messages.length) renderThread()
  } catch (err) { toast('Couldn\'t save settings: ' + err.message, true) }
}

$('openAbout').onclick = () => {
  $('aboutMode').textContent = mode === 'cloud'
    ? 'You are using the hosted demo. Chats stay in your browser, and nothing is stored on a server.'
    : 'Running live on Sharan\'s PC.'
  $('aboutDialog').showModal()
}

// "Jump to latest" button when scrolled up.
$('scroller').addEventListener('scroll', () => {
  const s = $('scroller')
  $('toBottom').hidden = s.scrollHeight - s.scrollTop - s.clientHeight < 200
}, { passive: true })
$('toBottom').onclick = scrollDown

// ---------- composer & global events ----------
function autosize() { const t = $('input'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 220) + 'px' }
$('form').addEventListener('submit', e => { e.preventDefault(); submit() })
$('input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit() } })
$('input').addEventListener('input', autosize)
$('input').addEventListener('paste', e => { const files = [...(e.clipboardData?.files || [])]; if (files.length) { e.preventDefault(); addFiles(files) } })
$('attach').onclick = () => $('fileInput').click()
$('fileInput').onchange = e => { addFiles([...e.target.files]); e.target.value = '' }
$('model').onchange = () => store.set('ofm.model', $('model').value)
$('newChat').onclick = newChat
$('menuBtn').onclick = () => $('app').classList.toggle('side-open')
$('scrim').onclick = closeSidebarMobile
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'o') { e.preventDefault(); newChat() }
  if (e.key === 'Escape' && controller) controller.abort()
})
let dragDepth = 0
window.addEventListener('dragenter', e => { if (e.dataTransfer?.types.includes('Files')) { dragDepth++; $('drop').classList.add('on') } })
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop').classList.remove('on') } })
window.addEventListener('dragover', e => e.preventDefault())
window.addEventListener('drop', e => { e.preventDefault(); dragDepth = 0; $('drop').classList.remove('on'); if (e.dataTransfer?.files.length) addFiles([...e.dataTransfer.files]) })

// Voice input (Chrome / Edge).
const SR = window.SpeechRecognition || window.webkitSpeechRecognition
if (SR) {
  const mic = $('mic'); mic.hidden = false
  let rec = null
  mic.onclick = () => {
    if (rec) { rec.stop(); return }
    rec = new SR(); rec.interimResults = true; rec.continuous = true; rec.lang = navigator.language || 'en-IN'
    const base = $('input').value
    rec.onresult = ev => { $('input').value = (base ? base + ' ' : '') + [...ev.results].map(r => r[0].transcript).join(''); autosize() }
    rec.onend = () => { rec = null; mic.classList.remove('on') }
    rec.onerror = ev => { if (ev.error !== 'aborted') toast('Voice input: ' + ev.error, true) }
    rec.start(); mic.classList.add('on')
  }
}

// ---------- start ----------
async function init() {
  await detectMode()
  document.body.classList.toggle('cloud', mode === 'cloud')
  setBusy(false)
  try { cfg = await api.config() } catch { setStatus('bad', 'Launcher offline'); toast('Start the app with start.mjs', true, 15000); return }
  endpoint = modelEndpoint(cfg)
  try { settings = { toolsOn: true, memoryOn: true, ...(await api.getSettings()) } } catch {}
  try { memory = await api.getMemory() } catch {}
  renderMemoryCount()
  await Promise.all([loadModels(), refreshChatList()])

  // Bring over the single conversation from the first version of this page, once.
  const old = mode === 'pc' ? store.get('ofm.messages', null) : null
  if (old?.length && !store.get('ofm.migrated', false)) {
    const imported = { id: newId(), title: 'Earlier chat', createdAt: Date.now(), updatedAt: Date.now(), messages: old.map(({ meta, ...m }) => ({ ...m, ...(meta ? { meta: { model: meta } } : {}) })) }
    try { await api.saveChat(imported); store.set('ofm.migrated', true); await refreshChatList() } catch {}
  }

  const fromHash = location.hash.match(/chat=([\w-]+)/)?.[1]
  const last = fromHash || store.get('ofm.lastChat', null)
  if (last && chatList.some(c => c.id === last)) await openChat(last)
  else newChat()
}
init()
