import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// server/ is CommonJS (.cjs); use require from the main ESM context.
const require = createRequire(import.meta.url)

let mainWindow
let tradingServer = null

function startTradingService() {
  try {
    const { start } = require('../server/trading-server.cjs')
    tradingServer = start()
    console.log('[achilles] shared-brain trading service started')
  } catch (e) {
    // Non-fatal: the cockpit still runs, it just won't show the shared brain.
    console.error('[achilles] failed to start trading service:', e && e.message || e)
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: '#05060f',
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
  })

  // Load the built app
  mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))

  // Open DevTools in dev
  // mainWindow.webContents.openDevTools()
}

app.whenReady().then(() => {
  startTradingService()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (tradingServer) { try { tradingServer.close() } catch (_) {} tradingServer = null }
  if (process.platform !== 'darwin') app.quit()
})
