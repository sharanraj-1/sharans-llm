// Reading files the user attaches: text/code/CSV as text, PDFs as extracted text, images as (shrunk) data URLs,
// and other binary files (Excel, Word, zip…) as raw bytes that the Python tool can open.
const MAX_TEXT_CHARS = 150000
const MAX_FILE_BYTES = 25 * 1024 * 1024
const MAX_IMAGE_SIDE = 1600

export function fmtSize(n) {
  return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(1) + ' MB'
}

function readAs(file, how) {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result)
    r.onerror = () => reject(r.error || new Error('Could not read file'))
    r[how](file)
  })
}

async function toBase64(file) {
  const url = await readAs(file, 'readAsDataURL')
  return url.slice(url.indexOf(',') + 1)
}

async function imageToDataUrl(file) {
  const src = await readAs(file, 'readAsDataURL')
  const img = new Image()
  await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('Not a readable image')); img.src = src })
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(img.width, img.height))
  if (scale === 1 && file.size < 1.5 * 1048576) return src
  const c = document.createElement('canvas')
  c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale)
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
  return c.toDataURL('image/jpeg', 0.85)
}

let pdfjsPromise = null
function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script')
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js'
      s.onload = () => {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
        resolve(window.pdfjsLib)
      }
      s.onerror = () => { pdfjsPromise = null; reject(new Error('Could not load the PDF reader (needs internet)')) }
      document.head.appendChild(s)
    })
  }
  return pdfjsPromise
}

async function pdfToText(file) {
  const pdfjs = await loadPdfJs()
  const doc = await pdfjs.getDocument({ data: await readAs(file, 'readAsArrayBuffer') }).promise
  const pages = []
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent()
    pages.push(`--- Page ${i} ---\n` + tc.items.map(it => it.str + (it.hasEOL ? '\n' : ' ')).join(''))
  }
  return pages.join('\n\n').trim()
}

const BINARY_EXT = /\.(xlsx|xlsm|xls|docx|doc|pptx|ppt|zip|parquet|sqlite|db|npy|pkl|ods|odt|epub|mp3|wav|ogg|mp4|mov|webm)$/i

export async function readFile(file) {
  if (file.size > MAX_FILE_BYTES) throw new Error(`Too big (${fmtSize(file.size)}, limit 25 MB)`)
  const name = file.name || 'pasted-image.png'
  if (file.type.startsWith('image/') && !/svg/.test(file.type)) {
    return { name, size: file.size, kind: 'image', dataUrl: await imageToDataUrl(file) }
  }
  if (file.type === 'application/pdf' || /\.pdf$/i.test(name)) {
    let text = await pdfToText(file)
    const hasText = !!text.replace(/--- Page \d+ ---/g, '').trim()
    const base64 = file.size < 10 * 1048576 ? await toBase64(file) : undefined
    if (!hasText) text = '(This PDF has no selectable text, it may be a scan.)'
    return { name, size: file.size, kind: 'text', text: text.slice(0, MAX_TEXT_CHARS), truncated: text.length > MAX_TEXT_CHARS, base64 }
  }
  if (BINARY_EXT.test(name)) {
    return { name, size: file.size, kind: 'binary', base64: await toBase64(file) }
  }
  let text = await readAs(file, 'readAsText')
  if ((text.slice(0, 4000).match(/\u0000|�/g) || []).length > 20) {
    return { name, size: file.size, kind: 'binary', base64: await toBase64(file) }
  }
  const truncated = text.length > MAX_TEXT_CHARS
  return { name, size: file.size, kind: 'text', text: truncated ? text.slice(0, MAX_TEXT_CHARS) : text, truncated }
}

// Bytes of every file attached anywhere in a chat, for the Python sandbox's /input folder.
export function collectInputFiles(messages) {
  const out = new Map()
  for (const m of messages) {
    for (const f of m.files || []) {
      let bytes
      if (f.base64) bytes = Uint8Array.from(atob(f.base64), c => c.charCodeAt(0))
      else if (f.kind === 'image' && f.dataUrl) bytes = Uint8Array.from(atob(f.dataUrl.split(',')[1]), c => c.charCodeAt(0))
      else if (f.kind === 'text') bytes = new TextEncoder().encode(f.text)
      if (bytes) out.set(f.name, bytes)
    }
  }
  return [...out].map(([name, data]) => ({ name, data }))
}
