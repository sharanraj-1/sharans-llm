// Shared checks for the hosted (Vercel) tool endpoints: only this site's own pages may call them,
// and each visitor gets a modest rate limit so the endpoints can't be used as a free proxy.
const hits = new Map()

export function guard(req, res) {
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return false }
  if (req.headers['x-ofm-chat'] !== '1') { res.status(403).json({ error: 'Missing app header' }); return false }
  const origin = req.headers.origin || ''
  const host = req.headers['x-forwarded-host'] || req.headers.host || ''
  if (origin && origin.replace(/^https?:\/\//, '') !== host) { res.status(403).json({ error: 'Origin not allowed' }); return false }
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown'
  const now = Date.now()
  const recent = (hits.get(ip) || []).filter(t => now - t < 60000)
  if (recent.length >= 30) { res.status(429).json({ error: 'Too many requests, wait a minute' }); return false }
  recent.push(now); hits.set(ip, recent)
  if (hits.size > 5000) hits.clear()
  return true
}

export function body(req) {
  if (typeof req.body === 'string') { try { return JSON.parse(req.body) } catch { return {} } }
  return req.body || {}
}
