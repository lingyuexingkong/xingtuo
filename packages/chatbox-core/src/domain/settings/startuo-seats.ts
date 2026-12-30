import { z } from 'zod'

/**
 * 星拓分身 · 三席位（写手 / 审稿 / 总结）配置与身份文本。
 *
 * 设计依据：D:\玲跃改造\星拓分身\P0-设计-v2-三胶囊与星拓面板.md 与 P0-设计-三席位按钮.md（4.1）。
 * - 显示名规则：角色名·（昵称 || 模型/厂商名），例：写手·豆包 / 审稿·DeepSeek / 总结·Kimi。
 * - 三席位可绑定任意厂商/型号，也允许同一模型复用为三个独立实例（只要身份/昵称不同）。
 * - 只存"用户配置"：昵称（后缀）、绑定模型、厂商展示名、角色指令。默认值由 resolve 系列函数给出。
 */

export const STARTUO_SEAT_IDS = ['A', 'B', 'C'] as const
export type StartuoSeatId = (typeof STARTUO_SEAT_IDS)[number]

/** 固定角色名（显示名 = 角色名·昵称）。 */
export const STARTUO_ROLE_LABELS: Record<StartuoSeatId, string> = {
  A: '写手',
  B: '审稿',
  C: '总结',
}

export const StartuoSeatSchema = z.object({
  /** 用户自起昵称（只填后缀，如「小D」）；空 = 用厂商/模型名 */
  nickname: z.string().optional().catch(undefined),
  provider: z.string().optional().catch(undefined),
  modelId: z.string().optional().catch(undefined),
  /** 厂商/模型展示名，如「豆包」「DeepSeek」「Kimi」 */
  vendorName: z.string().optional().catch(undefined),
  /** 该席位的角色系统指令（空 = 用内置默认） */
  instruction: z.string().optional().catch(undefined),
})

export type StartuoSeatConfig = z.infer<typeof StartuoSeatSchema>

/** Settings.startuoSeats 的存储结构（按席位 id 存）。 */
export const StartuoSeatsSchema = z
  .object({
    A: StartuoSeatSchema.optional(),
    B: StartuoSeatSchema.optional(),
    C: StartuoSeatSchema.optional(),
  })
  .optional()
  .catch(undefined)

export type StartuoSeatsSettings = z.infer<typeof StartuoSeatsSchema>

export const STARTUO_DEFAULT_INSTRUCTIONS: Record<StartuoSeatId, string> = {
  A: [
    '你是「写手」，本对话框的执笔与执行者：负责回答用户、执笔成稿、按审稿意见修订。',
    '你可以读取「星拓面板」（用户授权的工作目录）并按用户要求在其中写文件（项目目录/项目方案/执行进度/备份）。',
    '你不审核自己、不总结自己：审核由审稿席位负责，总结由总结席位负责。',
    '按审稿意见改稿时：先逐条判断是否采纳；人名/年代/定理条件（如奇偶数）/公式/数据这类事实必须先核对，拿不准就保留原稿说法或提出异议，不要整句照抄审稿给的句子；最后直接输出完整的新稿。',
  ].join('\n'),
  B: [
    '你是「审稿」，本对话框的独立审稿人。',
    '请审核下面这篇稿子（用户本轮给出的待审稿），逐条指出问题并给出可执行的修改建议；',
    '重点排查：事实/引用错误、逻辑跳跃、把假设写成了结论、量词放大、前后矛盾、旧毛病重犯。',
    '事实类判断要保守：只有你十分确定时才标“事实错误”并给正确说法；不确定的一律写“疑点，建议核对”，不要改成另一种说法；绝对不要把对的改成错的。',
    '不要重写全文，不要寒暄；结论要短、要能落地。',
    '如果用户在本轮附带了额外命令（例如让你先读星拓面板里的某个文件再对照审核），一并执行。',
    '输出时不要写任何标题、不要写署名或方括号署名行（系统会自动标注发言人），直接输出正文。',
  ].join('\n'),
  C: [
    '你是「总结」，本对话框的独立总结与建议者。',
    '请阅读下面给出的「星拓面板」内容（授权工作目录里的文件树与文件文本），对照用户的目标，',
    '给写手提出具体、可执行的修改建议（改哪份文件、改成什么、为什么）。',
    '你只读不写；你的建议会交给写手执行。不要重写全文、不要寒暄。',
    '输出时不要写任何标题、不要写署名或方括号署名行（系统会自动标注发言人），直接输出正文。',
  ].join('\n'),
}

/** 全部空配置（都未绑定）。 */
export function createEmptyStartuoSeats(): Record<StartuoSeatId, StartuoSeatConfig> {
  return { A: {}, B: {}, C: {} }
}

/** 把 Settings 里存的（可能 undefined / 缺字段）规范化成三席位完整对象。 */
export function resolveStartuoSeats(value: StartuoSeatsSettings | undefined): Record<StartuoSeatId, StartuoSeatConfig> {
  const resolved = createEmptyStartuoSeats()
  if (!value) {
    return resolved
  }
  for (const id of STARTUO_SEAT_IDS) {
    const seat = value[id]
    if (seat && typeof seat === 'object') {
      resolved[id] = { ...seat }
    }
  }
  return resolved
}

/** 该席位是否已绑定模型（写手 A 未绑定时可回落当前会话模型，由调用方处理）。 */
export function isStartuoSeatBound(seat: StartuoSeatConfig | undefined): boolean {
  return Boolean(seat?.provider && seat?.modelId)
}

/**
 * 显示名 = 角色名·（昵称 || 厂商名 || 兜底名（模型/会话模型）|| 未绑定）。
 * 例：写手·豆包、审稿·DeepSeek、总结·Kimi。
 */
export function startuoSeatDisplayName(
  id: StartuoSeatId,
  seat: StartuoSeatConfig | undefined,
  fallbackName?: string
): string {
  const role = STARTUO_ROLE_LABELS[id]
  const suffix =
    seat?.nickname?.trim() ||
    seat?.vendorName?.trim() ||
    fallbackName?.trim() ||
    (isStartuoSeatBound(seat) ? seat?.modelId?.trim() : '') ||
    '未绑定'
  return `${role}·${suffix}`
}

/** 用于上下文里的发言者前缀：【写手·豆包】 */
export function startuoSpeakerTag(displayName: string): string {
  return `【${displayName}】`
}

/** 该席位在对话流里的署名样式（P0 展示用）。 */
export function startuoSeatSignature(id: StartuoSeatId, displayName: string): string {
  switch (id) {
    case 'B':
      return `审核意见｜${displayName}`
    case 'C':
      return `总结建议｜${displayName}`
    default:
      return displayName
  }
}

export interface StartuoIdentityInput {
  id: StartuoSeatId
  /** 已 resolve 的三席位配置 */
  seats: Record<StartuoSeatId, StartuoSeatConfig>
  /** 显示名兜底（未绑定/未起昵称时用于渲染房间成员），按席位 */
  fallbackNames?: Partial<Record<StartuoSeatId, string>>
  /** 你的可见范围（按席位写死或由上层传入；不传则用内置默认） */
  visibleScope?: string
}

const DEFAULT_VISIBLE_SCOPE: Record<StartuoSeatId, string> = {
  A: '完整对话（含历次摘要）+ 审稿意见 + 总结建议；可见并可读写星拓面板（授权工作目录）。',
  B: '仅当前待审稿 + 你自己的审核线；看不到用户与写手的闲聊与完整历史。',
  C: '一次性请求，不带历史上下文；只见本次提供的星拓面板内容与任务指令。',
}

/** 生成拼进每个席位 system prompt 最前面的身份块（v1 设计稿 4.1）。 */
export function buildStartuoIdentityBlock(input: StartuoIdentityInput): string {
  const { id, seats, fallbackNames, visibleScope } = input
  const names: Record<StartuoSeatId, string> = {
    A: startuoSeatDisplayName('A', seats.A, fallbackNames?.A),
    B: startuoSeatDisplayName('B', seats.B, fallbackNames?.B),
    C: startuoSeatDisplayName('C', seats.C, fallbackNames?.C),
  }
  const me = names[id]
  const role = STARTUO_ROLE_LABELS[id]
  const roster = [
    '用户（人）',
    `${names.A}（对话席位 A，执笔）`,
    `${names.B}（审核席位 B，审稿）`,
    `${names.C}（总结席位 C，总结/建议）`,
  ].join('；')
  const scope = visibleScope?.trim() || DEFAULT_VISIBLE_SCOPE[id]
  const signature = startuoSeatSignature(id, me)
  return [
    `【你的身份】你是「${me}」，本对话框的「${role}」（${id} 席位）。`,
    `【房间成员】${roster}。`,
    `【你的可见范围】${scope}`,
    `【署名规则】引用他人发言请用全名「角色·昵称」；你的发言会署名为「${signature}」。`,
  ].join('\n')
}

/** 取该席位生效的角色指令（用户填了就用用户的，否则用内置默认）。 */
export function resolveStartuoInstruction(id: StartuoSeatId, seat: StartuoSeatConfig | undefined): string {
  const custom = seat?.instruction?.trim()
  return custom || STARTUO_DEFAULT_INSTRUCTIONS[id]
}
