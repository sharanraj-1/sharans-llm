// Web tools shared by the PC launcher (start.mjs) and the Vercel functions (api/tools/*):
// web search and reading public web pages.
import dns from 'node:dns/promises'
import net from 'node:net'

export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36'

export const decodeEntities = s => s
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
export const stripTags = s => decodeEntities(s.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()

// Search order: Tavily (if a free key is set) → DuckDuckGo's no-JS page → Wikipedia.
// If DuckDuckGo answers with its bot check we simply move on; we never try to get past it.
export async function webSearch(query, max = 8, { tavilyKey } = {}) {
  if (!query) throw new Error('query is required')
  max = Math.min(Math.max(+max || 8, 1), 10)
  if (tavilyKey) {
    try { return await tavilySearch(query, max, tavilyKey) } catch (e) { console.error('Tavily search failed:', e.message) }
  }
  try { return await ddgSearch(query, max) } catch (e) {
    const wiki = await wikipediaSearch(query, max)
    return { ...wiki, note: `General web search is unavailable right now (${e.message}). These results are from Wikipedia only; for other sites, use fetch_webpage on a URL you know (e.g. an official site). A free Tavily key in Settings makes search reliable.` }
  }
}

async function tavilySearch(query, max, key) {
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ query, max_results: max, search_depth: 'basic' }), signal: AbortSignal.timeout(25000),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const j = await res.json()
  return { query, source: 'tavily', results: (j.results || []).map(r => ({ title: r.title, url: r.url, snippet: (r.content || '').slice(0, 500) })) }
}

async function wikipediaSearch(query, max) {
  const res = await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=${max}&srsearch=${encodeURIComponent(query)}`, {
    headers: { 'user-agent': 'SharansLLM/1.0 (personal chat app)' }, signal: AbortSignal.timeout(15000),
  })
  const j = await res.json()
  const results = (j.query?.search || []).map(r => ({ title: r.title, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, '_'))}`, snippet: stripTags(r.snippet) }))
  if (!results.length) throw new Error('Web search is unavailable right now and Wikipedia had no results. Try fetch_webpage on a known site.')
  return { query, source: 'wikipedia', results }
}

async function ddgSearch(query, max) {
  const res = await fetch('https://html.duckduckgo.com/html/', {
    method: 'POST',
    headers: { 'user-agent': UA, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ q: query }),
    signal: AbortSignal.timeout(20000),
  })
  const html = await res.text()
  if (res.status === 202 || /anomaly|challenge-form/i.test(html)) throw new Error('DuckDuckGo is showing a bot check')
  const results = []
  const re = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>)?/g
  for (let m; (m = re.exec(html)) && results.length < max;) {
    let url = decodeEntities(m[1])
    const u = url.match(/[?&]uddg=([^&]+)/)
    if (u) url = decodeURIComponent(u[1])
    if (url.startsWith('//')) url = 'https:' + url
    if (/duckduckgo\.com\/y\.js/.test(url)) continue // ads
    results.push({ title: stripTags(m[2]), url, snippet: stripTags(m[3] || '') })
  }
  if (!results.length) throw new Error('no results')
  return { query, source: 'duckduckgo', results }
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number)
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
  }
  const v = ip.toLowerCase()
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:127.') || v.startsWith('::ffff:10.') || v.startsWith('::ffff:192.168.')
}

// Only public web pages: the model can be steered by text it reads, so it must not reach private networks.
async function assertPublicUrl(raw) {
  let u
  try { u = new URL(raw) } catch { throw new Error('Not a valid URL') }
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http and https links can be read')
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true })
  if (addrs.some(a => isPrivateIp(a.address))) throw new Error('Local and private network addresses are blocked')
  return u
}

function htmlToText(html) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]
  let body = html
    .replace(/<(script|style|noscript|svg|iframe|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
  const main = body.match(/<(main|article)[\s\S]*?<\/\1>/i)
  if (main && main[0].length > 2000) body = main[0]
  body = body
    .replace(/<\/(p|div|section|li|tr|h[1-6]|br|header|footer|blockquote|pre)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' ')
  body = decodeEntities(body).replace(/[ \t\f\v]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim()
  return { title: title ? stripTags(title) : '', text: body }
}

export async function fetchPage(url, maxChars = 20000) {
  maxChars = Math.min(Math.max(+maxChars || 20000, 1000), 40000)
  let target = await assertPublicUrl(url)
  let res
  for (let hop = 0; hop < 5; hop++) {
    res = await fetch(target, { headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5' }, redirect: 'manual', signal: AbortSignal.timeout(20000) })
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      target = await assertPublicUrl(new URL(res.headers.get('location'), target).href)
      continue
    }
    break
  }
  if (!res.ok) throw new Error(`The page returned HTTP ${res.status}`)
  const type = res.headers.get('content-type') || ''
  if (!/text|json|xml|javascript/.test(type)) throw new Error(`Can't read this kind of content (${type || 'unknown'})`)
  const raw = (await res.text()).slice(0, 3_000_000)
  const { title, text } = /html/.test(type) ? htmlToText(raw) : { title: '', text: raw }
  return { url: target.href, title, text: text.slice(0, maxChars), truncated: text.length > maxChars }
}
