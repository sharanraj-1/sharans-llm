import { guard, body } from '../_guard.js'
import { webSearch } from '../../server/web-tools.mjs'

export default async function handler(req, res) {
  if (!guard(req, res)) return
  try {
    const b = body(req)
    res.status(200).json(await webSearch(b.query, b.max, { tavilyKey: b.tavilyKey || process.env.TAVILY_API_KEY }))
  } catch (e) {
    res.status(500).json({ error: e.message || String(e) })
  }
}
