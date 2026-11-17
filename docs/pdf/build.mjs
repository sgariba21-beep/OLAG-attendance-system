// Builds docs/pdf/*.pdf from the Markdown guides in docs/.
//
//   cd docs/pdf
//   npm install
//   npm run build
//
// Uses the Chrome or Edge already installed on this computer (set CHROME_PATH
// to use another one). Re-run it after editing any of the guides.

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { marked } from 'marked'
import puppeteer from 'puppeteer-core'

const here = path.dirname(fileURLToPath(import.meta.url))
const docsDir = path.resolve(here, '..')
const repoRoot = path.resolve(docsDir, '..')
const REPO_BLOB = 'https://github.com/sgariba21-beep/OLAG-attendance-system/blob/main/'

const DOCS = [
  { md: 'setup-guide.md',        pdf: 'OLAG Setup and Operations Guide.pdf' },
  { md: 'manual-super-admin.md', pdf: 'OLAG Super Admin Manual.pdf' },
  { md: 'manual-admin.md',       pdf: 'OLAG Admin Manual.pdf' },
  { md: 'manual-teacher.md',     pdf: 'OLAG Teacher Manual.pdf' },
]

const BROWSERS = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean)

const edition = new Date().toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })

const decodeEntities = (s) =>
  s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
   .replace(/&quot;/g, '"').replace(/&#39;/g, "'")

const stripTags = (s) => s.replace(/<[^>]+>/g, '')

// The same anchors GitHub gives headings, so the guides' #links keep working.
function slugger() {
  const seen = new Map()
  return (text) => {
    const base = decodeEntities(stripTags(text)).trim().toLowerCase()
      .replace(/[^\w\- ]/g, '')
      .replace(/ /g, '-')
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    return n ? `${base}-${n}` : base
  }
}

function toHtml(markdown, mdFile, logoDataUri) {
  let html = marked.parse(markdown)

  const slug = slugger()
  html = html.replace(/<h([1-6])>([\s\S]*?)<\/h\1>/g,
    (_, level, inner) => `<h${level} id="${slug(inner)}">${inner}</h${level}>`)

  // Links to another guide become plain references: each PDF travels on its
  // own, and Chrome would bake this computer's file path into the link.
  // Links to other files in the repo point at GitHub; #anchors stay as they are.
  const guides = new Set(DOCS.map((d) => d.md))
  html = html.replace(/<a href="([^"]+)">([\s\S]*?)<\/a>/g, (whole, href, text) => {
    if (/^(https?:|mailto:|#)/.test(href)) return whole
    const [file, anchor] = href.split('#')
    if (guides.has(file)) return `<span class="xref">${text}</span>`
    const repoPath = path.relative(repoRoot, path.resolve(path.dirname(mdFile), file)).split(path.sep).join('/')
    return `<a href="${REPO_BLOB}${repoPath}${anchor ? `#${anchor}` : ''}">${text}</a>`
  })

  // Short tables move to the next page whole instead of leaving a row behind.
  // Longer ones may split; their header row repeats on the next page.
  html = html.replace(/<table>([\s\S]*?)<\/table>/g, (whole, inner) =>
    (inner.match(/<tr>/g) ?? []).length <= 8 ? whole.replace('<table>', '<table class="keep">') : whole)

  // Two-column contents list.
  html = html.replace(/(<h2 id="contents">[\s\S]*?<\/h2>\s*)<(ul|ol)>/, '$1<$2 class="toc">')

  // Title block in place of the Markdown's first heading.
  const h1 = html.match(/<h1 id="([^"]*)">([\s\S]*?)<\/h1>/)
  const fullTitle = h1 ? decodeEntities(stripTags(h1[2])) : path.basename(mdFile, '.md')
  const title = fullTitle.includes(' — ') ? fullTitle.split(' — ').pop() : fullTitle
  const head = `
    <header class="doc-head">
      <img class="logo" src="${logoDataUri}" alt="">
      <div>
        <div class="kicker">Our Lady Of Grace SHS · Attendance System</div>
        <h1 id="${h1 ? h1[1] : ''}">${title}</h1>
        <div class="meta">${edition}</div>
      </div>
    </header>`
  html = h1 ? html.replace(h1[0], head) : head + html

  return { html, title }
}

async function main() {
  const executablePath = BROWSERS.find((p) => existsSync(p))
  if (!executablePath) throw new Error('No Chrome or Edge found. Set CHROME_PATH to one.')

  const css = await readFile(path.join(here, 'style.css'), 'utf8')
  const logo = await readFile(path.join(repoRoot, 'frontend/public/olag-logo.jpg'))
  const logoDataUri = `data:image/jpeg;base64,${logo.toString('base64')}`

  const browser = await puppeteer.launch({ executablePath, headless: true })
  try {
    for (const doc of DOCS) {
      const mdFile = path.join(docsDir, doc.md)
      const { html, title } = toHtml(await readFile(mdFile, 'utf8'), mdFile, logoDataUri)

      const page = await browser.newPage()
      await page.setContent(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>` +
        `<style>${css}</style></head><body>${html}</body></html>`,
        { waitUntil: 'load' },
      )
      await page.pdf({
        path: path.join(here, doc.pdf),
        format: 'A4',
        printBackground: true,
        tagged: true,
        outline: true,
        margin: { top: '16mm', bottom: '18mm', left: '16mm', right: '16mm' },
        displayHeaderFooter: true,
        headerTemplate: '<div></div>',
        footerTemplate: `
          <div style="width:100%; margin:0 16mm; padding-top:4pt; border-top:0.5pt solid #d7dce8;
                      display:flex; justify-content:space-between;
                      font-family:'Segoe UI',Arial,sans-serif; font-size:7.5pt; color:#5b6475;">
            <span>${title} · Our Lady Of Grace SHS</span>
            <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
          </div>`,
      })
      await page.close()
      console.log(`${doc.md} -> ${doc.pdf}`)
    }
  } finally {
    await browser.close()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
