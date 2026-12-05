// Markdown rendering: marked + DOMPurify + highlight.js + KaTeX from the CDN, with a plain-text fallback offline.
const escapeHtml = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
export { escapeHtml }

if (window.marked) window.marked.setOptions({ gfm: true, breaks: true })

export function renderMarkdown(src) {
  if (!src) return ''
  if (window.marked && window.DOMPurify) {
    // Protect LaTeX from markdown mangling (underscores, backslashes).
    const maths = []
    const keep = m => { maths.push(m); return `@@MATH${maths.length - 1}@@` }
    let text = src
      .replace(/```[\s\S]*?(```|$)/g, m => `@@CODE${maths.push(m) - 1}@@`)
      .replace(/\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)/g, keep)
    text = text.replace(/@@CODE(\d+)@@/g, (_, i) => maths[+i])
    let html = window.marked.parse(text)
    html = html.replace(/@@MATH(\d+)@@/g, (_, i) => escapeHtml(maths[+i]))
    return window.DOMPurify.sanitize(html, { ADD_ATTR: ['target'] })
  }
  return '<p style="white-space:pre-wrap">' + escapeHtml(src) + '</p>'
}

export function enhance(el) {
  el.querySelectorAll('a[href]').forEach(a => { if (!a.getAttribute('href').startsWith('#')) { a.target = '_blank'; a.rel = 'noopener noreferrer' } })
  el.querySelectorAll('pre > code').forEach(code => {
    if (code.dataset.done) return
    code.dataset.done = '1'
    if (window.hljs) { try { window.hljs.highlightElement(code) } catch {} }
    const btn = document.createElement('button')
    btn.className = 'copy-code'; btn.type = 'button'; btn.textContent = 'Copy'
    btn.onclick = () => { navigator.clipboard.writeText(code.innerText); btn.textContent = 'Copied'; setTimeout(() => (btn.textContent = 'Copy'), 1200) }
    code.parentElement.appendChild(btn)
  })
  if (window.renderMathInElement) {
    try {
      window.renderMathInElement(el, {
        delimiters: [
          { left: '$$', right: '$$', display: true }, { left: '\\[', right: '\\]', display: true },
          { left: '\\(', right: '\\)', display: false },
        ],
        throwOnError: false, ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code'],
      })
    } catch {}
  }
}
