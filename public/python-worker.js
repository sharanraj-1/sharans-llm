// Python sandbox: Pyodide (CPython compiled to WebAssembly) running in a Web Worker.
// It can't touch your real files or programs; it only sees files copied into /input.
importScripts('https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js')

const ready = loadPyodide()

const PRELUDE = `
import os, sys, io, base64, shutil
os.makedirs('/input', exist_ok=True)
shutil.rmtree('/output', ignore_errors=True)
os.makedirs('/output', exist_ok=True)
os.chdir('/output')
os.environ['MPLBACKEND'] = 'AGG'
import warnings; warnings.filterwarnings('ignore', category=DeprecationWarning)
# Pyodide has no SSL module; some libraries (fpdf2) only need these names to exist at import time.
import urllib.request as _ur
for _n in ('HTTPSHandler',):
    if not hasattr(_ur, _n): setattr(_ur, _n, type(_n, (_ur.BaseHandler,), {}))
import http.client as _hc
if not hasattr(_hc, 'HTTPSConnection'): _hc.HTTPSConnection = type('HTTPSConnection', (_hc.HTTPConnection,), {})
`

const COLLECT_FIGURES = `
_ofm_figs = []
if 'matplotlib.pyplot' in sys.modules:
    import matplotlib.pyplot as _plt
    for _n in _plt.get_fignums():
        _b = io.BytesIO()
        _plt.figure(_n).savefig(_b, format='png', dpi=110, bbox_inches='tight')
        _ofm_figs.append(base64.b64encode(_b.getvalue()).decode())
    _plt.close('all')
_ofm_figs
`

self.onmessage = async ({ data }) => {
  const { id, code, files } = data
  let stdout = '', stderr = ''
  try {
    const py = await ready
    py.setStdout({ batched: s => { stdout += s + '\n' } })
    py.setStderr({ batched: s => { stderr += s + '\n' } })
    py.runPython(PRELUDE)
    for (const f of files || []) {
      const safe = f.name.replace(/[\\/]/g, '_')
      py.FS.writeFile('/input/' + safe, f.data)
    }
    // Installs numpy, pandas, matplotlib, scipy, sklearn, Pillow, openpyxl… automatically from the imports.
    await py.loadPackagesFromImports(code, { messageCallback: () => {}, errorCallback: s => { stderr += s + '\n' } })
    // Packages pandas uses behind the scenes, and pure-Python ones that come from PyPI.
    if (/\bdocx\b|python-docx|pptx/i.test(code)) await py.loadPackage('lxml', { messageCallback: () => {} }).catch(e => { stderr += String(e) + '\n' })
    const pip = []
    if (/excel|xlsx|openpyxl/i.test(code)) pip.push('openpyxl')
    if (/\.xls\b|xlrd/i.test(code)) pip.push('xlrd')
    if (/import docx|from docx/.test(code)) pip.push('python-docx')
    if (/import fpdf|from fpdf/.test(code)) pip.push('fpdf2')
    if (/xlsxwriter/i.test(code)) pip.push('xlsxwriter')
    if (/import pptx|from pptx/.test(code)) pip.push('python-pptx')
    if (pip.length) {
      await py.loadPackage('micropip', { messageCallback: () => {} })
      const micropip = py.pyimport('micropip')
      for (const p of pip) { try { await micropip.install(p) } catch (e) { stderr += `Could not install ${p}: ${e}\n` } }
    }
    let result = await py.runPythonAsync(code)
    if (result !== undefined && result !== null) {
      try { result = typeof result === 'object' && result.toString ? result.toString() : String(result) } catch { result = String(result) }
    } else result = ''
    const figs = py.runPython(COLLECT_FIGURES).toJs()
    const outputs = []
    const walk = dir => {
      for (const name of py.FS.readdir(dir)) {
        if (name === '.' || name === '..') continue
        const p = dir + '/' + name
        const st = py.FS.stat(p)
        if (py.FS.isDir(st.mode)) walk(p)
        else if (st.size <= 30 * 1024 * 1024) outputs.push({ name: p.slice('/output/'.length), data: py.FS.readFile(p) })
      }
    }
    walk('/output')
    self.postMessage({ id, ok: true, stdout, stderr, result, figures: figs, outputs })
  } catch (e) {
    self.postMessage({ id, ok: false, stdout, stderr, error: String(e && e.message || e) })
  }
}
