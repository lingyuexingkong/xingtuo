import { app, ipcMain } from 'electron'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'

/**
 * 星拓分身 · 只追加存证日志（哈希链）：
 *   <userData>/startuo/ledger.jsonl 每行一条记录：
 *   { seq, ts, seat, displayName, msgId, kind, textHash, textLength, preview, prevHash, hash }
 * - 只追加、不修改/删除任何已有行；
 * - 每条记录的 hash = sha256(prevHash | seq | ts | seat | displayName | msgId | kind | textHash)，
 *   形成哈希链：改中间任意一行，后面所有行的 prevHash 都会对不上；
 * - 属于本地“可校验的防篡改留痕”（自证），不等于第三方可信时间（后续可接 Zenodo DOI / TSA）。
 */

export const STARTUO_LEDGER_CHANNEL = 'startuo:ledger:append'

export interface StartuoLedgerAppendRequest {
  seat: string
  displayName?: string
  msgId?: string
  kind?: string
  text: string
}

interface LedgerState {
  filePath: string
  seq: number
  lastHash: string
}

let state: LedgerState | null = null

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

function getState(): LedgerState {
  if (state) return state
  const dir = path.join(app.getPath('userData'), 'startuo')
  fs.mkdirSync(dir, { recursive: true })
  const filePath = path.join(dir, 'ledger.jsonl')
  let seq = 0
  let lastHash = 'genesis'
  try {
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, 'utf8')
      const lines = content.split('\n').filter((line) => line.trim().length > 0)
      const last = lines[lines.length - 1]
      if (last) {
        const parsed = JSON.parse(last) as { seq?: number; hash?: string }
        if (typeof parsed.seq === 'number') seq = parsed.seq
        if (typeof parsed.hash === 'string') lastHash = parsed.hash
      }
    }
  } catch {
    // 读尾部失败时从 seq=0/genesis 重新起链（已有旧行保留不删）
  }
  state = { filePath, seq, lastHash }
  return state
}

export function appendStartuoLedger(entry: StartuoLedgerAppendRequest): {
  ok: boolean
  error?: string
  seq?: number
  hash?: string
  filePath?: string
} {
  const text = typeof entry?.text === 'string' ? entry.text : ''
  const st = getState()
  const ts = new Date().toISOString()
  const seq = st.seq + 1
  const seat = String(entry?.seat || 'system')
  const displayName = entry?.displayName ?? null
  const msgId = entry?.msgId ?? null
  const kind = entry?.kind || 'message'
  const textHash = sha256(text)
  const prevHash = st.lastHash
  const hash = sha256(`${prevHash}|${seq}|${ts}|${seat}|${displayName ?? ''}|${msgId ?? ''}|${kind}|${textHash}`)
  const record = {
    seq,
    ts,
    seat,
    displayName,
    msgId,
    kind,
    textHash,
    textLength: text.length,
    preview: text.replace(/\s+/g, ' ').slice(0, 80),
    prevHash,
    hash,
  }
  fs.appendFileSync(st.filePath, `${JSON.stringify(record)}\n`, 'utf8')
  st.seq = seq
  st.lastHash = hash
  return { ok: true, seq, hash, filePath: st.filePath }
}

export function registerStartuoLedgerHandlers(): void {
  ipcMain.handle(STARTUO_LEDGER_CHANNEL, async (_event, request: StartuoLedgerAppendRequest) => {
    try {
      return appendStartuoLedger(request)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
}
