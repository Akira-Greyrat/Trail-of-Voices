// Run after editing the two SVGs. Use the same Chromium renderer as the UI tests.
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

// Tauri uses the first entry. Windows Explorer selects the best available size.
const sizes = [64, 16, 20, 24, 32, 40, 48, 96, 128, 256]
async function render(page, name) {
  const base = path.resolve(__dirname, '../shell/icons', name)
  const svg = fs.readFileSync(base + '.svg', 'utf8')
  const header = Buffer.alloc(6 + 16 * sizes.length)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(sizes.length, 4)
  const chunks = [header]
  let offset = header.length
  for (const [i, size] of sizes.entries()) {
    const data = await page.evaluate(async ({ svg, size }) => {
      const image = new Image()
      image.src = 'data:image/svg+xml,' + encodeURIComponent(svg)
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      canvas.getContext('2d').drawImage(image, 0, 0, size, size)
      return canvas.toDataURL('image/png').split(',')[1]
    }, { svg, size })
    const png = Buffer.from(data, 'base64')
    const at = 6 + 16 * i
    header[at] = header[at + 1] = size % 256
    header.writeUInt16LE(1, at + 4)
    header.writeUInt16LE(32, at + 6)
    header.writeUInt32LE(png.length, at + 8)
    header.writeUInt32LE(offset, at + 12)
    chunks.push(png)
    offset += png.length
  }
  fs.writeFileSync(base + '.ico', Buffer.concat(chunks))
}

async function build() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const page = await browser.newPage()
    for (const name of ['azure', 'endfield']) await render(page, name)
  } finally {
    await browser.close()
  }
}
build().catch(error => { console.error(error); process.exitCode = 1 })
