// OpenAI-compatible model calls: to this PC's launcher (which relays to Our Free Model) or to Pollinations in cloud mode.
// `endpoint` is { baseUrl, headers } from api.modelEndpoint().

export async function listModels(endpoint) {
  const res = await fetch(endpoint.baseUrl + '/models', { headers: endpoint.headers, ...endpoint.fetchOpts })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  const j = await res.json()
  return (j.data || j).map(m => m.id || m.name)
}

export async function complete(endpoint, body, signal) {
  const res = await fetch(endpoint.baseUrl + '/chat/completions', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json', ...endpoint.headers }, body: JSON.stringify(body), ...endpoint.fetchOpts,
  })
  return res.json()
}

// One streamed chat-completions call, including tool calls.
export async function streamChat({ endpoint, model, messages, tools, signal, onDelta }) {
  const res = await fetch(endpoint.baseUrl + '/chat/completions', {
    method: 'POST', ...endpoint.fetchOpts,
    signal,
    headers: { 'Content-Type': 'application/json', ...endpoint.headers },
    body: JSON.stringify({
      model, messages, stream: true, stream_options: { include_usage: true },
      ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
    }),
  })
  if (!res.ok) {
    let msg = `Request failed (HTTP ${res.status})`
    try { const j = await res.json(); msg = j.error?.message || j.message || msg } catch {}
    const err = new Error(msg); err.status = res.status; throw err
  }
  const out = { content: '', reasoning: '', toolCalls: [], usage: null, finish: null }
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    const lines = buf.split('\n'); buf = lines.pop()
    for (const line of lines) {
      const t = line.trim()
      if (!t.startsWith('data:')) continue
      const data = t.slice(5).trim()
      if (!data || data === '[DONE]') continue
      let j; try { j = JSON.parse(data) } catch { continue }
      if (j.error) { const err = new Error(j.error.message || 'Stream error'); err.status = j.error.code; throw err }
      if (j.usage) out.usage = j.usage
      const choice = j.choices?.[0]
      if (!choice) continue
      const d = choice.delta || choice.message || {}
      if (d.content) out.content += d.content
      const r = d.reasoning_content || d.reasoning
      if (typeof r === 'string') out.reasoning += r
      for (const tc of d.tool_calls || []) {
        const i = tc.index ?? out.toolCalls.length
        const acc = out.toolCalls[i] ||= { id: '', type: 'function', function: { name: '', arguments: '' } }
        if (tc.id) acc.id = tc.id
        const name = tc.function?.name
        if (name) acc.function.name = !acc.function.name || name.startsWith(acc.function.name) ? name : acc.function.name + name
        if (tc.function?.arguments) acc.function.arguments += tc.function.arguments
      }
      if (choice.finish_reason) out.finish = choice.finish_reason
      onDelta?.(out)
    }
  }
  out.toolCalls = out.toolCalls.filter(Boolean).map((tc, i) => ({ ...tc, id: tc.id || `call_${Date.now().toString(36)}_${i}` }))
  return out
}

// Lenient JSON for tool arguments (models sometimes wrap them in code fences or leave trailing junk).
export function parseArgs(s) {
  if (!s) return {}
  if (typeof s === 'object') return s
  const t = s.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')
  try { return JSON.parse(t) } catch {}
  const m = t.match(/\{[\s\S]*\}/)
  if (m) { try { return JSON.parse(m[0]) } catch {} }
  return { _raw: s }
}
