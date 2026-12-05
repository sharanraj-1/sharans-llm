// The assistant's tools: what the model is told about them, and the code that runs each one.
import { api, mode } from './api.js'
import { collectInputFiles } from './attachments.js'

const fn = (name, description, properties, required = Object.keys(properties)) =>
  ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } })

export const TOOL_DEFS = [
  fn('web_search', 'Search the web for current information, news, facts, prices, docs. Returns titles, links and snippets. Follow up with fetch_webpage to read a result in full.', {
    query: { type: 'string', description: 'Search query' },
  }),
  fn('fetch_webpage', 'Read the text of a public web page (articles, docs, Wikipedia, etc).', {
    url: { type: 'string', description: 'Full http(s) URL' },
  }),
  fn('generate_image', 'Create an image from a text description. The image is shown to the user automatically, so do not repeat its URL. Write a detailed visual prompt in English.', {
    prompt: { type: 'string', description: 'Detailed description of the image: subject, style, lighting, composition' },
    width: { type: 'integer', description: 'Pixels, 256-2048, default 1024' },
    height: { type: 'integer', description: 'Pixels, 256-2048, default 1024' },
  }, ['prompt']),
  fn('generate_video', 'Create a short video clip from a text description. Needs a paid key in Settings; if it fails, offer an animated GIF via run_python instead.', {
    prompt: { type: 'string', description: 'Description of the video scene and motion' },
  }),
  fn('run_python', [
    'Run Python 3 code in a sandbox (Pyodide, in the browser). Use it for maths, data analysis, charts, file conversion and creating files.',
    'Available: numpy, pandas, matplotlib, scipy, scikit-learn, sympy, Pillow, openpyxl, statsmodels, networkx, beautifulsoup4 and more (imported packages install automatically).',
    'For Word files use python-docx (import docx), for PDFs use fpdf2 (from fpdf import FPDF) or matplotlib, for PowerPoint use python-pptx (import pptx); they install automatically.',
    'Files the user attached are in /input/<filename>. Save files to give the user (xlsx, csv, png, gif, pdf, docx…) into the current folder /output; they become download links.',
    'Matplotlib figures are captured and shown automatically. Use print() for results. No internet access.',
  ].join(' '), {
    code: { type: 'string', description: 'Python code to run' },
  }),
  fn('create_file', 'Save a text-based file for the user to download (e.g. .md, .txt, .csv, .html, .json, .py, .svg, .js). For Excel, Word, PDF or images use run_python instead.', {
    filename: { type: 'string', description: 'File name with extension' },
    content: { type: 'string', description: 'Full file contents' },
  }),
  fn('save_memory', 'Remember a lasting fact about the user for future chats (name, preferences, goals, projects, context). Use when the user asks you to remember something or shares something clearly worth keeping. One short fact per call.', {
    fact: { type: 'string', description: 'The fact, written in third person, e.g. "Prefers short answers"' },
  }),
  fn('delete_memory', 'Forget a remembered fact (when the user asks to forget it or it is no longer true).', {
    id: { type: 'string', description: 'The memory id shown in brackets, e.g. m3' },
  }),
  fn('search_past_chats', 'Search the user\'s earlier conversations by keyword, to recall what was discussed before.', {
    query: { type: 'string', description: 'Keywords' },
  }),
]

// Models sometimes invent slightly different tool names.
const ALIASES = {
  search: 'web_search', websearch: 'web_search', google: 'web_search', bing_search: 'web_search', browser_search: 'web_search',
  webfetch: 'fetch_webpage', fetch: 'fetch_webpage', fetch_url: 'fetch_webpage', browse: 'fetch_webpage', open_url: 'fetch_webpage', read_url: 'fetch_webpage', visit: 'fetch_webpage',
  image: 'generate_image', create_image: 'generate_image', text_to_image: 'generate_image', image_gen: 'generate_image', draw: 'generate_image',
  video: 'generate_video', create_video: 'generate_video', text_to_video: 'generate_video',
  python: 'run_python', code: 'run_python', execute_python: 'run_python', code_interpreter: 'run_python', run_code: 'run_python', python_exec: 'run_python',
  write_file: 'create_file', save_file: 'create_file',
  remember: 'save_memory', add_memory: 'save_memory', memory: 'save_memory', forget: 'delete_memory',
}
export const resolveTool = name => {
  const n = String(name || '').trim().toLowerCase().replace(/^functions?\./, '')
  return TOOL_DEFS.some(t => t.function.name === n) ? n : ALIASES[n] || n
}

export function toolLabel(name, args) {
  const a = args || {}
  switch (name) {
    case 'web_search': return `Searching the web: ${a.query || ''}`
    case 'fetch_webpage': return `Reading ${a.url || 'page'}`
    case 'generate_image': return `Generating image: ${a.prompt || ''}`
    case 'generate_video': return `Generating video: ${a.prompt || ''}`
    case 'run_python': return 'Running Python'
    case 'create_file': return `Creating ${a.filename || 'file'}`
    case 'save_memory': return `Remembering: ${a.fact || ''}`
    case 'delete_memory': return `Forgetting ${a.id || ''}`
    case 'search_past_chats': return `Searching past chats: ${a.query || ''}`
    default: return `Tool: ${name}`
  }
}

// ---------- Python sandbox ----------
let worker = null, seq = 0
const waiting = new Map()
function getWorker() {
  if (!worker) {
    worker = new Worker('python-worker.js')
    worker.onmessage = ({ data }) => { const w = waiting.get(data.id); if (w) { waiting.delete(data.id); w.resolve(data) } }
    worker.onerror = e => { for (const w of waiting.values()) w.reject(new Error(e.message || 'Python failed to start')); waiting.clear(); worker = null }
  }
  return worker
}
export function warmPython() { try { getWorker() } catch {} }

function runPython(code, files, signal, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const id = ++seq
    const w = getWorker()
    const kill = msg => { waiting.delete(id); w.terminate(); if (worker === w) worker = null; reject(new Error(msg)) }
    const timer = setTimeout(() => kill(`Python took longer than ${timeoutMs / 1000}s and was stopped`), timeoutMs)
    signal?.addEventListener('abort', () => { clearTimeout(timer); kill('Stopped') }, { once: true })
    waiting.set(id, { resolve: d => { clearTimeout(timer); resolve(d) }, reject: e => { clearTimeout(timer); reject(e) } })
    w.postMessage({ id, code, files })
  })
}

const clip = (s, n) => (s && s.length > n ? s.slice(0, n) + `\n…(${s.length - n} more characters cut)` : s || '')

// ---------- running tools ----------
// Returns { content: what the model sees, display: what the user sees }.
export async function runTool(name, args, ctx) {
  const { signal, memory } = ctx
  switch (name) {
    case 'web_search': {
      const r = await api.search(args.query, 8)
      return {
        content: (r.note ? r.note + '\n\n' : '') + JSON.stringify(r.results),
        display: { sources: r.results.map(x => ({ title: x.title, url: x.url })) },
      }
    }
    case 'fetch_webpage': {
      const r = await api.fetchPage(args.url)
      return {
        content: `Title: ${r.title}\nURL: ${r.url}\n\n${r.text}${r.truncated ? '\n…(truncated)' : ''}`,
        display: { sources: [{ title: r.title || r.url, url: r.url }] },
      }
    }
    case 'generate_image': {
      ctx.onProgress?.(mode === 'cloud' ? 'painting… (up to a minute)' : 'free images take up to a minute…')
      const r = await api.image({ prompt: args.prompt, width: args.width, height: args.height })
      return {
        content: `Image generated and already displayed to the user (${r.width}x${r.height}). Do not include the URL or markdown image in your reply; just briefly describe what you made.`,
        display: { images: [{ url: r.url, prompt: r.prompt }] },
      }
    }
    case 'generate_video': {
      const r = await api.video({ prompt: args.prompt })
      return { content: 'Video generated and already displayed to the user.', display: { videos: [{ url: r.url }] } }
    }
    case 'run_python': {
      if (!args.code) throw new Error('code is required')
      ctx.onProgress?.('Starting Python (first run downloads ~10 MB)…')
      const r = await runPython(args.code, collectInputFiles(ctx.messages), signal)
      const images = [], files = [], videos = []
      // If the code saved its own image files, those are the charts; don't show the same figure twice.
      const savedImages = (r.outputs || []).some(o => /\.(png|jpe?g|gif|webp|svg)$/i.test(o.name))
      for (const [i, b64] of (savedImages ? [] : r.figures || []).entries()) {
        const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
        images.push({ url: (await api.saveBytes(`chart-${i + 1}.png`, bytes)).url })
      }
      for (const o of r.outputs || []) {
        const saved = await api.saveBytes(o.name.replace(/\//g, '_'), o.data)
        if (/\.(png|jpe?g|gif|webp)$/i.test(o.name)) images.push({ url: saved.url })
        else if (/\.(mp4|webm)$/i.test(o.name)) videos.push({ url: saved.url })
        files.push({ url: saved.url, name: o.name, size: saved.size })
      }
      const parts = []
      if (r.stdout) parts.push('stdout:\n' + clip(r.stdout, 12000))
      if (r.result) parts.push('result: ' + clip(r.result, 4000))
      if (r.stderr) parts.push('stderr:\n' + clip(r.stderr, 4000))
      if (!r.ok) parts.push('ERROR:\n' + clip(r.error, 6000))
      if (images.length) parts.push(`${images.length} image(s)/chart(s) are already displayed to the user. Do not add markdown image links for them.`)
      if (files.length) parts.push('Download links are already shown to the user for: ' + files.map(f => f.name).join(', ') + '. Do not write links or paths for them.')
      return {
        content: parts.join('\n\n') || '(no output)',
        error: !r.ok,
        display: { code: args.code, output: [r.stdout, r.result, r.stderr, r.ok ? '' : r.error].filter(Boolean).join('\n').trim(), images, files, videos },
      }
    }
    case 'create_file': {
      if (!args.filename) throw new Error('filename is required')
      const r = await api.saveText(args.filename, args.content ?? '')
      return { content: `Saved ${r.name} (${r.size} bytes); a download link is shown to the user.`, display: { files: [{ url: r.url, name: r.name, size: r.size }] } }
    }
    case 'save_memory': {
      const fact = String(args.fact || '').trim()
      if (!fact) throw new Error('fact is required')
      const list = await api.getMemory()
      if (list.some(m => m.text.toLowerCase() === fact.toLowerCase())) return { content: 'Already remembered.', display: {} }
      const id = 'm' + (list.reduce((n, m) => Math.max(n, +m.id.slice(1) || 0), 0) + 1)
      list.push({ id, text: fact, createdAt: Date.now() })
      await api.saveMemory(list)
      memory?.onChange?.(list)
      return { content: `Saved to memory as [${id}].`, display: { note: 'Saved to memory' } }
    }
    case 'delete_memory': {
      const list = await api.getMemory()
      const id = String(args.id || '').replace(/[[\]]/g, '')
      const next = list.filter(m => m.id !== id)
      if (next.length === list.length) throw new Error(`No memory with id ${id}`)
      await api.saveMemory(next)
      memory?.onChange?.(next)
      return { content: `Forgot [${id}].`, display: { note: 'Removed from memory' } }
    }
    case 'search_past_chats': {
      const r = await api.searchChats(args.query)
      return { content: r.results.length ? JSON.stringify(r.results) : 'No matching past chats.', display: {} }
    }
    default:
      throw new Error(`Unknown tool "${name}". Available tools: ${TOOL_DEFS.map(t => t.function.name).join(', ')}`)
  }
}
