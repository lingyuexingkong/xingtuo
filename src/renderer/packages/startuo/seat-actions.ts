import { createSummaryModel } from '@chatbox/core/application/context'
import { createMessage, type Message, type ModelProvider } from '@shared/types'
import { getProviderDisplayName } from '@shared/providers'
import {
  buildStartuoIdentityBlock,
  isStartuoSeatBound,
  resolveStartuoInstruction,
  startuoSeatDisplayName,
  type StartuoSeatId,
} from '@shared/startuo/seats'
import { getMessageText } from '@shared/utils/message'
import { createModel } from '@/adapters'
import { rendererApplication } from '@/app/renderer-application'
import { getEffectiveContextWindow } from '@/packages/context-management/context-pressure'
import { convertToModelMessages } from '@/packages/model-calls/message-utils'
import { settingsStore } from '@/stores/settingsStore'
import { insertMessage, persistStreamingMessage, submitNewUserMessage, updateStreamingCache } from '@/stores/session/messages'
import { getStartuoSeatsResolved } from '@/stores/startuoSeats'

/**
 * 星拓分身 · 审稿（B）/ 总结（C）席位动作（P0 第 3 刀）。
 * - 审稿：点审稿胶囊左半 → 独立请求（身份块 + 内置审核指令 + 用户上轮命令 + 本轮待审稿 + 审稿自己的审核线）
 *         → 输出的审核意见以「审核意见｜审稿·昵称｜时间」署名消息追加到当前会话（写手下一轮能看到）。
 * - 总结：点总结胶囊左半 → 读取星拓面板（授权工作目录，只读）→ 给写手提议 → 以「总结建议｜总结·昵称｜时间」追加。
 * - 总结席位是一次性无状态请求（不保存上下文）。
 */

export interface StartuoReviewEntry {
  draftText: string
  reviewText: string
  ts: number
}

const REVIEW_LINE_PREFIX = 'startuo:reviewline:'
const REVIEW_LINE_SUMMARY_PREFIX = 'startuo:reviewline-summary:'
const MAX_REVIEW_ENTRIES = 12
const MAX_REVIEW_CHARS = 6000
const MAX_PANEL_CHARS = 30000

export function loadStartuoReviewLine(sessionId: string): StartuoReviewEntry[] {
  try {
    const raw = window.localStorage.getItem(REVIEW_LINE_PREFIX + sessionId)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (e): e is StartuoReviewEntry =>
        e && typeof e.draftText === 'string' && typeof e.reviewText === 'string' && typeof e.ts === 'number'
    )
  } catch {
    return []
  }
}

export function loadStartuoReviewLineSummary(sessionId: string): string {
  try {
    return window.localStorage.getItem(REVIEW_LINE_SUMMARY_PREFIX + sessionId) || ''
  } catch {
    return ''
  }
}

function saveStartuoReviewLine(sessionId: string, entries: StartuoReviewEntry[]): void {
  try {
    window.localStorage.setItem(REVIEW_LINE_PREFIX + sessionId, JSON.stringify(entries.slice(-MAX_REVIEW_ENTRIES)))
  } catch {
    // 存储失败不影响主流程
  }
}

function saveStartuoReviewLineSummary(sessionId: string, summary: string): void {
  try {
    if (summary) {
      window.localStorage.setItem(REVIEW_LINE_SUMMARY_PREFIX + sessionId, summary)
    } else {
      window.localStorage.removeItem(REVIEW_LINE_SUMMARY_PREFIX + sessionId)
    }
  } catch {
    // ignore
  }
}

function formatTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

async function readRecentMessages(sessionId: string): Promise<Message[]> {
  try {
    const sessions = rendererApplication.sessions as unknown as {
      readSessionTranscriptWindow: (request: {
        sessionId: string
        limit: number
        origin?: 'tail'
      }) => Promise<{ messages?: Array<{ message?: Message }> } | null>
    }
    const page = await sessions.readSessionTranscriptWindow({ sessionId, limit: 30, origin: 'tail' })
    const rows = page?.messages ?? []
    return rows.map((row) => row.message).filter((m): m is Message => Boolean(m))
  } catch {
    return []
  }
}

function extractModelText(result: { contentParts?: Array<{ type?: string; text?: string }> }): string {
  const parts = result.contentParts ?? []
  return parts
    .filter((p) => p.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text || '')
    .join('')
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .trim()
}

function resolveSeatFallbackNames(seats: ReturnType<typeof getStartuoSeatsResolved>): Partial<
  Record<StartuoSeatId, string>
> {
  const globalSettings = settingsStore.getState().getSettings()
  const fallback: Partial<Record<StartuoSeatId, string>> = {}
  // 写手未绑定独立模型时，用默认对话模型厂商名兜底显示
  const defaultChat = globalSettings.defaultChatModel
  if (defaultChat?.provider) {
    fallback.A = getProviderDisplayName(defaultChat.provider as ModelProvider, globalSettings.customProviders)
  }
  return fallback
}

const SEAT_MAX_OUTPUT_TOKENS = 1400

/** 审稿输出硬规矩：只出意见清单，不重写全文（省 tokens）。 */
const REVIEW_OUTPUT_RULES = [
  '【输出要求（重要）】只输出审稿意见清单：每条 = 问题（带定位，如“第2段/第3句”）+ 问题类型 + 一句修改建议。',
  '修改建议用“建议……”口吻：只给要点或需要改的短句（可给“建议改成：……”），不要输出可直接粘贴的整句成品稿，不要整段复述原稿。',
  '【事实类要保守】人名、年代、定理的条件（如奇偶数）、公式、数据：只有你十分确定时才写“事实错误”并给出正确说法；不确定就只写“疑点：建议核对××”，不要改成另一种说法。宁可不提，不可改错（例如不能把偶数改成奇数）。',
  '不要重写或附上“完整修改后的稿子/全文版本”，不要在末尾再加全文或总结稿；除非用户在消息里明确说“给出完整修改稿”。',
  '不要重复自己以前的审稿意见；只讲这一稿需要改的地方，按重要性排序，能短则短。',
].join('\n')

/** 总结输出硬规矩：只给建议清单，不重写全文。 */
const ADVICE_OUTPUT_RULES = [
  '【输出要求（重要）】只输出可执行的建议清单：改哪份文件/哪一段、改成什么、为什么，能短则短。',
  '不要重写或附上全文/整份文件内容（除非用户明确要求）。',
].join('\n')

/** 独立调用某个席位的模型（一次性请求，无会话上下文）。 */
async function chatWithSeat(
  seatId: StartuoSeatId,
  systemText: string,
  userText: string,
  opts?: { sessionId?: string; signal?: AbortSignal; onDelta?: (text: string) => void }
): Promise<{ text: string; usage?: Message['usage'] }> {
  const seats = getStartuoSeatsResolved()
  const seat = seats[seatId]
  if (!isStartuoSeatBound(seat)) {
    throw new Error(`${seatId} 席位还没有绑定模型`)
  }
  const globalSettings = settingsStore.getState().getSettings()
  const callSettings = {
    ...globalSettings,
    provider: seat.provider as ModelProvider,
    modelId: seat.modelId as string,
    // 席位一次性的审稿/总结请求不需要长篇大论：限制最大输出 tokens（省调用费）
    maxTokens: SEAT_MAX_OUTPUT_TOKENS,
  }
  const { model, providerOptions } = await createSummaryModel(callSettings, createModel, 1600)
  const promptMessages: Message[] = [createMessage('system', systemText), createMessage('user', userText)]
  const coreMessages = await convertToModelMessages(promptMessages, {
    modelSupportVision: model.isSupportVision(),
  })
  const chatOptions = {
    sessionId: opts?.sessionId,
    signal: opts?.signal,
    providerOptions,
    onResultChange: (data: { contentParts?: Array<{ type?: string; text?: string }> }) => {
      if (!opts?.onDelta) return
      opts.onDelta(extractModelText({ contentParts: data?.contentParts ?? [] }))
    },
  } as Parameters<typeof model.chat>[1]
  const result = await model.chat(coreMessages, chatOptions)
  const resultLike = result as {
    contentParts?: Array<{ type?: string; text?: string }>
    usage?: Record<string, unknown>
  }
  return { text: extractModelText(resultLike), usage: normalizeUsage(resultLike.usage) }
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (value && typeof value === 'object' && typeof (value as { total?: unknown }).total === 'number') {
    return (value as { total: number }).total
  }
  return undefined
}

function normalizeUsage(raw: Record<string, unknown> | undefined): Message['usage'] | undefined {
  if (!raw) return undefined
  const usage: NonNullable<Message['usage']> = {
    inputTokens: toNumber(raw.inputTokens ?? raw.promptTokens),
    outputTokens: toNumber(raw.outputTokens ?? raw.completionTokens),
    totalTokens: toNumber(raw.totalTokens),
    cachedInputTokens: toNumber(raw.cachedInputTokens ?? raw.cacheReadInputTokens),
  }
  if (usage.totalTokens === undefined && (usage.inputTokens !== undefined || usage.outputTokens !== undefined)) {
    usage.totalTokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)
  }
  if (usage.totalTokens === undefined) return undefined
  return usage
}

/** 星拓席位消息（审稿/总结）的标记：aiProvider 固定为 "startuo-seat"，昵称存 message.name。 */
export const STARTUO_SEAT_AI_PROVIDER = 'startuo-seat'

/** 去掉模型输出开头重复的标题/署名行（如【审核意见｜审稿·小红】、审稿意见），避免与系统标注重复。 */
function stripSeatOutputHeader(text: string, kind: '审稿意见' | '总结建议'): string {
  const lines = text.trim().split(/\r?\n/)
  let i = 0
  while (i < lines.length) {
    const line = lines[i].trim()
    if (!line) {
      i++
      continue
    }
    if (/^【\s*(审核意见|审稿意见|总结建议|总结意见)[^】]*】\s*$/.test(line)) {
      i++
      continue
    }
    if (line === kind || line === '审核意见' || line === '审稿意见' || line === '总结建议') {
      i++
      continue
    }
    break
  }
  const cleaned = lines.slice(i).join('\n').trim()
  return cleaned || text.trim()
}

function resolveSeatProviderName(provider: string | undefined): string {
  if (!provider) return ''
  const globalSettings = settingsStore.getState().getSettings()
  return getProviderDisplayName(provider as ModelProvider, globalSettings.customProviders) || provider
}

/** 并发锁：同一会话、同一席位同时只允许一个请求（防重复点击）。 */
const inFlightSeatRuns = new Set<string>()

/**
 * 流式运行一个席位：先插入一条 generating 占位消息，边生成边更新 UI 缓存（每 2 秒落盘检查点），
 * 结束后把最终文本（去重标题）写入并落盘。失败也把消息落成失败态，不会遗留“生成中”。
 */
async function streamSeatMessage(opts: {
  sessionId: string
  seatId: 'B' | 'C'
  displayName: string
  provider?: string
  modelId?: string
  textStripKind: '审稿意见' | '总结建议'
  system: string
  user: string
}): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const message = createMessage('assistant', '')
  message.generating = true
  message.aiProvider = STARTUO_SEAT_AI_PROVIDER
  message.name = opts.displayName
  message.aiProviderName = resolveSeatProviderName(opts.provider)
  message.modelId = opts.modelId
  await insertMessage(opts.sessionId, message)

  let streamedText = ''
  let lastCheckpoint = Date.now()
  const paint = (text: string) => {
    message.contentParts = [{ type: 'text', text }]
    updateStreamingCache(opts.sessionId, message)
    if (Date.now() - lastCheckpoint > 2000) {
      lastCheckpoint = Date.now()
      void persistStreamingMessage(opts.sessionId, message, { checkpoint: true }).catch(() => undefined)
    }
  }

  try {
    const { text, usage } = await chatWithSeat(opts.seatId, opts.system, opts.user, {
      sessionId: opts.sessionId,
      onDelta: (partial) => {
        streamedText = partial
        paint(partial)
      },
    })
    const cleaned = stripSeatOutputHeader(text || streamedText, opts.textStripKind)
    if (!cleaned) {
      message.generating = false
      message.contentParts = [{ type: 'text', text: '（模型返回了空内容）' }]
      await persistStreamingMessage(opts.sessionId, message, { refreshCounting: true })
      return { ok: false, error: '模型返回了空内容' }
    }
    message.contentParts = [{ type: 'text', text: cleaned }]
    message.generating = false
    message.finishReason = 'stop'
    if (usage) {
      message.usage = usage
    }
    await persistStreamingMessage(opts.sessionId, message, { refreshCounting: true })
    return { ok: true, text: cleaned }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    message.generating = false
    message.error = reason
    if (!streamedText) {
      message.contentParts = [{ type: 'text', text: `（生成失败：${reason}）` }]
    }
    await persistStreamingMessage(opts.sessionId, message).catch(() => undefined)
    return { ok: false, error: reason }
  }
}

function buildReviewLineText(sessionId: string): string {
  const summary = loadStartuoReviewLineSummary(sessionId)
  const entries = loadStartuoReviewLine(sessionId)
  const lines: string[] = []
  if (summary) {
    lines.push(`【审核线摘要（早前审过的稿与意见，已压缩）】\n${summary}`)
  }
  for (const entry of entries) {
    lines.push(
      `【上一轮审核｜${formatTime(entry.ts)}】\n待审稿（节选）：${entry.draftText.slice(0, 400)}\n我给的意见（节选）：${entry.reviewText.slice(0, 400)}`
    )
  }
  return lines.join('\n\n')
}

export interface StartuoSeatActionResult {
  ok: boolean
  error?: string
  text?: string
  /** 审稿/总结完成后是否已自动发转交语并触发写手回复 */
  autoRelayed?: boolean
}

/** 审稿/总结完成后的自动转交语（以用户消息发出，触发写手回复；用户无需再打一句）。 */
function buildSeatRelayText(kind: 'review' | 'advice'): string {
  const seats = getStartuoSeatsResolved()
  const fallback = resolveSeatFallbackNames(seats)
  const nameA = startuoSeatDisplayName('A', seats.A, fallback.A)
  if (kind === 'review') {
    const nameB = startuoSeatDisplayName('B', seats.B)
    return `【审稿转交】请${nameA} 按${nameB} 的上述审核意见改稿：逐条判断是否采纳；事实性内容（人名/年代/定理条件/数据）先核对，拿不准就保留原说法或提出异议；采纳的按意思自己重写，不要整句照抄。请直接输出完整的修改后新稿，并用一两句说明改了哪几处、哪条没采纳及原因；我后面会对照你新一轮修改和不同意见再安排复审。`
  }
  const nameC = startuoSeatDisplayName('C', seats.C)
  return `【总结转交】请${nameA} 按${nameC} 的上述总结建议（可结合星拓面板）改稿：采纳的按意思自己重写，不要整句照抄；事实性内容先核对；如涉及星拓面板里的文件，文件不存在时用 write_file 新建、只改局部时才用 edit_file；直接输出完整新稿或说明改了哪些文件，并简要说明哪条没采纳及原因。`
}

async function autoRelayToWriter(sessionId: string, kind: 'review' | 'advice'): Promise<boolean> {
  try {
    const msg = createMessage('user', buildSeatRelayText(kind))
    await submitNewUserMessage(sessionId, { newUserMsg: msg, needGenerating: true })
    return true
  } catch (error) {
    console.error('[startuo] auto relay to writer failed:', error)
    return false
  }
}

/** 审稿（B）：审核「点击这一刻写手的最后一条回复」。 */
export async function runStartuoReview(sessionId: string): Promise<StartuoSeatActionResult> {
  const lockKey = `${sessionId}:B`
  if (inFlightSeatRuns.has(lockKey)) {
    return { ok: false, error: '审稿正在进行中，请稍候…' }
  }
  inFlightSeatRuns.add(lockKey)
  try {
    const seats = getStartuoSeatsResolved()
    const seatB = seats.B
    if (!isStartuoSeatBound(seatB)) {
      return { ok: false, error: '审稿席位还没有绑定模型：右键审稿胶囊 → 选择模型' }
    }
    const messages = await readRecentMessages(sessionId)
    const draft = [...messages].reverse().find((m) => m.role === 'assistant' && getMessageText(m, false).trim())
    if (!draft) {
      return { ok: false, error: '还没有可审的稿子：先让写手回复一条再点审稿' }
    }
    const draftText = getMessageText(draft, false).trim()
    const lastUser = [...messages].reverse().find((m) => m.role === 'user')
    const userCommand = lastUser ? getMessageText(lastUser, false).trim() : ''

    const displayB = startuoSeatDisplayName('B', seatB)
    const identity = buildStartuoIdentityBlock({
      id: 'B',
      seats,
      fallbackNames: resolveSeatFallbackNames(seats),
    })
    const instruction = resolveStartuoInstruction('B', seatB)
    const reviewLine = buildReviewLineText(sessionId)

    const userContent = [
      userCommand ? `【用户本轮消息（可能包含给你的命令）】\n${userCommand}` : '',
      `【本轮待审稿】\n${draftText}`,
      reviewLine ? `【你自己的审核线】\n${reviewLine}` : '',
      '请按你的职责审核上面这篇待审稿，给出可执行的修改建议。',
    ]
      .filter(Boolean)
      .join('\n\n')

    const streamed = await streamSeatMessage({
      sessionId,
      seatId: 'B',
      displayName: displayB,
      provider: seatB.provider,
      modelId: seatB.modelId,
      textStripKind: '审稿意见',
      system: `${identity}\n\n${instruction}\n\n${REVIEW_OUTPUT_RULES}`,
      user: userContent,
    })
    if (!streamed.ok) {
      return { ok: false, error: streamed.error }
    }

    const entries = loadStartuoReviewLine(sessionId)
    entries.push({
      draftText: draftText.slice(0, MAX_REVIEW_CHARS),
      reviewText: streamed.text.slice(0, MAX_REVIEW_CHARS),
      ts: Date.now(),
    })
    saveStartuoReviewLine(sessionId, entries)

    // 审稿意见出完 → 自动发转交语并触发写手修改（用户无需中间插一句）
    const autoRelayed = await autoRelayToWriter(sessionId, 'review')

    return { ok: true, text: streamed.text, autoRelayed }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    inFlightSeatRuns.delete(lockKey)
  }
}

/** 总结（C）：读星拓面板内容（只读）→ 给写手提修改建议（一次性，不留上下文）。 */
export async function runStartuoPanelAdvice(
  sessionId: string,
  workingDir: string | undefined
): Promise<StartuoSeatActionResult> {
  const lockKey = `${sessionId}:C`
  if (inFlightSeatRuns.has(lockKey)) {
    return { ok: false, error: '总结正在进行中，请稍候…' }
  }
  inFlightSeatRuns.add(lockKey)
  try {
    const seats = getStartuoSeatsResolved()
    const seatC = seats.C
    if (!isStartuoSeatBound(seatC)) {
      return { ok: false, error: '总结席位还没有绑定模型：右键总结胶囊 → 选择模型' }
    }
    const panelDir = (workingDir || '').trim()
    if (!panelDir) {
      return { ok: false, error: '还没有授权工作目录：在输入框下方「工作目录」里授权一个文件夹（星拓面板）' }
    }
    const ipc = (window as unknown as { electronAPI?: { invoke: (channel: string, ...args: unknown[]) => Promise<unknown> } })
      .electronAPI
    if (!ipc?.invoke) {
      return { ok: false, error: '当前环境无法读取本地工作目录（仅桌面版可用）' }
    }
    const res = (await ipc.invoke('startuo:panel:read-content', {
      rootDir: panelDir,
      maxChars: MAX_PANEL_CHARS,
    })) as {
      ok?: boolean
      error?: string
      tree?: string[]
      text?: string
      fileCount?: number
      truncatedFiles?: number
    }
    if (!res?.ok) {
      return { ok: false, error: res?.error || '读取星拓面板失败' }
    }

    const displayC = startuoSeatDisplayName('C', seatC)
    const identity = buildStartuoIdentityBlock({
      id: 'C',
      seats,
      fallbackNames: resolveSeatFallbackNames(seats),
    })
    const instruction = resolveStartuoInstruction('C', seatC)
    const treeText = (res.tree || []).slice(0, 200).join('\n')
    const userContent = [
      `【星拓面板目录】${panelDir}`,
      `【文件树】\n${treeText || '（空）'}`,
      `【文件内容（最多 ${MAX_PANEL_CHARS} 字，已收录 ${res.fileCount ?? 0} 个；截断 ${res.truncatedFiles ?? 0} 个）】\n${res.text || '（没有可读的文本文件）'}`,
      '请阅读以上星拓面板内容，给写手提出具体、可执行的修改建议（改哪份文件、改成什么、为什么）。',
    ].join('\n\n')

    const streamed = await streamSeatMessage({
      sessionId,
      seatId: 'C',
      displayName: displayC,
      provider: seatC.provider,
      modelId: seatC.modelId,
      textStripKind: '总结建议',
      system: `${identity}\n\n${instruction}\n\n${ADVICE_OUTPUT_RULES}`,
      user: userContent,
    })
    if (!streamed.ok) {
      return { ok: false, error: streamed.error }
    }

    // 总结建议出完 → 自动发转交语并触发写手修改
    const autoRelayed = await autoRelayToWriter(sessionId, 'advice')

    return { ok: true, text: streamed.text, autoRelayed }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    inFlightSeatRuns.delete(lockKey)
  }
}

/** 审稿右半：用总结席位（C）压缩审稿审核线（摘要 + 保留最近 2 条）。 */
export async function compressStartuoReviewLine(sessionId: string): Promise<StartuoSeatActionResult> {
  const lockKey = `${sessionId}:compressB`
  if (inFlightSeatRuns.has(lockKey)) {
    return { ok: false, error: '审稿审核线正在压缩中，请稍候…' }
  }
  inFlightSeatRuns.add(lockKey)
  try {
    const seats = getStartuoSeatsResolved()
    if (!isStartuoSeatBound(seats.C)) {
      return { ok: false, error: '压缩审稿审核线需要先给总结席位绑定模型（右键总结胶囊）' }
    }
    const entries = loadStartuoReviewLine(sessionId)
    if (entries.length < 3) {
      return { ok: false, error: '审稿审核线还很短（不足 3 条），暂时不需要压缩' }
    }
    const oldEntries = entries.slice(0, entries.length - 2)
    const recentEntries = entries.slice(-2)
    const transcript = oldEntries
      .map(
        (e, i) =>
          `【第 ${i + 1} 条】待审稿（节选）：${e.draftText.slice(0, 500)}\n审核意见（节选）：${e.reviewText.slice(0, 500)}`
      )
      .join('\n\n')
    const displayC = startuoSeatDisplayName('C', seats.C)
    const identity = buildStartuoIdentityBlock({
      id: 'C',
      seats,
      fallbackNames: resolveSeatFallbackNames(seats),
    })
    const system = `${identity}\n\n你是总结席位，正在帮审稿席位压缩它的审核线。请把下面这些历史审稿记录压缩成简洁摘要，保留：反复出现的问题、已经提过的主要意见要点、审过的稿件主题。不要遗漏关键结论，不要寒暄。`
    const user = `审核线历史（将被压缩）：\n\n${transcript}\n\n请输出不超过 400 字的摘要。`
    const { text } = await chatWithSeat('C', system, user, { sessionId })
    if (!text) {
      return { ok: false, error: '总结模型返回了空内容' }
    }
    const prevSummary = loadStartuoReviewLineSummary(sessionId)
    saveStartuoReviewLineSummary(sessionId, `${prevSummary ? `${prevSummary}\n` : ''}${text}`.slice(0, 4000))
    saveStartuoReviewLine(sessionId, recentEntries)
    return { ok: true, text }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    inFlightSeatRuns.delete(lockKey)
  }
}

/** 审稿席位（B）审核线的上下文统计（估算）。 */
export interface StartuoSeatBStats {
  percent: number
  tokens: number
  entries: number
  contextWindow: number
}

export function getStartuoSeatBStats(sessionId: string): StartuoSeatBStats | null {
  try {
    const seats = getStartuoSeatsResolved()
    const seatB = seats.B
    if (!isStartuoSeatBound(seatB)) return null
    const entries = loadStartuoReviewLine(sessionId)
    const summary = loadStartuoReviewLineSummary(sessionId)
    const chars = summary.length + entries.reduce((n, e) => n + e.draftText.length + e.reviewText.length, 0)
    const tokens = Math.ceil(chars / 1.6) + entries.length * 60
    const globalSettings = settingsStore.getState().getSettings()
    // 模型窗口未知时用兜底值（估算口径），避免永远显示 —
    const FALLBACK_CONTEXT_WINDOW = 128000
    const contextWindow =
      getEffectiveContextWindow(globalSettings, seatB.provider!, seatB.modelId!) || FALLBACK_CONTEXT_WINDOW
    const percent = Math.max(0, Math.min(100, Math.round((tokens / contextWindow) * 100)))
    return { percent, tokens, entries: entries.length + (summary ? 1 : 0), contextWindow }
  } catch {
    return null
  }
}

/** 总结席位（C）模型的上下文窗口估算值（无状态，仅用于面板显示“模型限制”）。 */
export function getStartuoSeatCContextWindow(): number | null {
  try {
    const seats = getStartuoSeatsResolved()
    const seatC = seats.C
    if (!isStartuoSeatBound(seatC)) return null
    const globalSettings = settingsStore.getState().getSettings()
    return getEffectiveContextWindow(globalSettings, seatC.provider!, seatC.modelId!) || 128000
  } catch {
    return null
  }
}

/** 审稿席位（B）审核线的上下文占比估算（%）。 */
export function estimateStartuoSeatBPercent(sessionId: string): number | null {
  return getStartuoSeatBStats(sessionId)?.percent ?? null
}
