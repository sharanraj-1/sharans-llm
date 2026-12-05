import { guard, body } from '../_guard.js'
import { fetchPage } from '../../server/web-tools.mjs'

export default async function handler(req, res) {
  if (!guard(req, res)) return
  try {
    const b = body(req)
    res.status(200).json(await fetchPage(b.url, b.maxChars))
  } catch (e) {
    res.status(500).json({ error: e.message || String(e) })
  }
}
