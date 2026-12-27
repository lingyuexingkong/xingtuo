import { startuoSeatDisplayName } from '@shared/startuo/seats'
import type { Message } from '@shared/types'
import { getMessageText } from '@shared/utils/message'
import { getStartuoSeatsResolved } from '@/stores/startuoSeats'

/**
 * 星拓分身 · 存证日志写入（渲染侧）：把消息/审稿/总结/转交语记入主进程的只追加哈希链日志。
 * 主进程实现见 src/main/startuo-ledger.ts。
 */

const recordedKeys = new Set<string>()

function shortKey(text: string): string {
  return `${text.length}:${text.slice(0, 24)}`
}

function getIpc(): { invoke: (channel: string, ...args: unknown[]) => Promise<unknown> } | null {
  if (typeof window === 'undefined') return null
  const ipc = (window as unknown as { electronAPI?: { invoke: (channel: string, ...args: unknown[]) => Promise<unknown> } })
    .electronAPI
  return ipc?.invoke ? ipc : null
}

export function recordStartuoLedger(params: {
  seat: string
  displayName?: string
  msgId?: string
  kind?: string
  text: string
}): void {
  try {
    const text = params.text || ''
    if (!text.trim()) return
    const key = `${params.msgId ?? ''}|${params.seat}|${params.kind ?? 'message'}|${shortKey(text)}`
    if (recordedKeys.has(key)) return
    recordedKeys.add(key)
    const ipc = getIpc()
    if (!ipc) return
    void ipc
      .invoke('startuo:ledger:append', {
        seat: params.seat,
        displayName: params.displayName,
        msgId: params.msgId,
        kind: params.kind ?? 'message',
        text,
      })
      .catch(() => undefined)
  } catch (error) {
    console.error('[startuo] ledger record failed:', error)
  }
}

/** 根据消息自动判定席位并记账：用户 / 写手 A / 审稿 B / 总结 C。 */
export function recordStartuoLedgerForMessage(msg: Message | undefined | null): void {
  try {
    if (!msg || !msg.id || msg.generating) return
    const text = getMessageText(msg)
    if (!text || !text.trim()) return
    if (msg.role === 'user') {
      recordStartuoLedger({ seat: 'user', displayName: '用户', msgId: msg.id, text })
      return
    }
    if (msg.role === 'assistant') {
      if (msg.aiProvider === 'startuo-seat' && msg.name) {
        const seat = msg.name.startsWith('总结') ? 'C' : 'B'
        recordStartuoLedger({ seat, displayName: msg.name, msgId: msg.id, text })
      } else {
        const seats = getStartuoSeatsResolved()
        recordStartuoLedger({
          seat: 'A',
          displayName: startuoSeatDisplayName('A', seats.A, msg.aiProviderName),
          msgId: msg.id,
          text,
        })
      }
    }
  } catch (error) {
    console.error('[startuo] ledger record failed:', error)
  }
}
