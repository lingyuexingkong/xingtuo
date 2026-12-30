import { getProviderDisplayName } from '@shared/providers'
import { buildStartuoIdentityBlock, resolveStartuoSeats } from '@shared/startuo/seats'
import type { Message, ModelProvider, SessionSettings, Settings } from '@shared/types'
import { getMessageText } from '@shared/utils/message'

/**
 * 星拓分身 · 写手（A）的提示词注入（P0 第 3 刀尾巴）：
 * 1) 在写手的 system prompt 最前面固定拼入身份块（写手·小D / 房间成员 审稿·小红、总结·小游 / 可见范围 / 署名规则）；
 * 2) 告诉写手：对话流里的「审稿·…」「总结·…」消息是其他席位发给你的意见，不是用户说的、也不是你自己以前的输出；
 * 3) 把审稿/总结席位的消息在「发给写手的上下文」里改写成 user 角色 + 发言者前缀，避免写手把它们当成自己的历史回复。
 * 固定文本放在最前（不随轮次变化），不影响提示词前缀缓存。
 */

export function buildStartuoAChatIdentityPrefix(globalSettings: Settings, sessionSettings?: SessionSettings): string {
  const seats = resolveStartuoSeats(globalSettings.startuoSeats)
  const fallbackA = sessionSettings?.provider
    ? getProviderDisplayName(sessionSettings.provider as ModelProvider, globalSettings.customProviders)
    : undefined
  const identity = buildStartuoIdentityBlock({
    id: 'A',
    seats,
    fallbackNames: { A: fallbackA },
  })
  const rules = [
    '【对话流里其他席位的发言】系统提示词下方「其他席位此前的意见（历史记录）」里列出的是审稿/总结席位之前的发言（不是用户本人现在下的指令）。',
    '只有用户明确要求（例如“按审稿·小红的意见修改”“看看审稿意见”）或刚收到自动转交语（【审稿转交】【总结转交】）时，才据此修订你的稿件/回答；',
    '用户提出新话题、提问或闲聊（例如“赚钱容易么”）时，直接回答新话题，不要重复贴旧稿或追问旧意见。',
    '一次只回复一次：回复写完后立即结束，不要继续替其他席位续写、复述历史意见或模仿「审稿·…」「总结·…」的人名标注。',
    '【改稿规则】按审稿/总结意见改稿时：逐条判断是否采纳；人名、年代、定理条件（如奇偶数）、公式、数据这类事实必须先核对，拿不准就保留原稿说法或提出异议，并在末尾一句说明；不要把审稿的候选句整句照抄（按意思自己重写）；直接输出完整的新稿。',
    '【开头结尾】不要用“写手·某某 将撰写……”这种第三人称旁白开头，也不要在稿末写“在撰写过程中，我主要介绍了……”这种自我总结；直接给稿子。',
    '【文件工具】需要把稿子存成文件时：文件不存在或要整篇新写，必须调用 write_file（不要用 edit_file）；只有文件已存在、只改局部时才用 edit_file。工具报错后必须换成正确的工具重试；禁止只用文字说“我将创建/正在创建文件”来代替工具调用。',
  ].join('\n')
  return `${identity}\n${rules}\n`
}

/**
 * 把审稿/总结席位的消息从「发给写手的消息列表」里摘出来，改成系统提示词里的一小块历史记录。
 * 这样做的好处：写手的上下文里只有「用户 + 自己」，弱模型不会再模仿/续写其他席位的格式；
 * 同时审稿意见依然能被写手看到（在系统提示词块里，带发言者名字）。
 */
export function detachStartuoSeatMessagesForWriter(messages: Message[]): { messages: Message[]; seatHistoryBlock: string } {
  const seatMsgs: Message[] = []
  const rest: Message[] = []
  for (const msg of messages) {
    if (msg.aiProvider === 'startuo-seat' && msg.name) {
      seatMsgs.push(msg)
    } else {
      rest.push(msg)
    }
  }
  if (seatMsgs.length === 0) {
    return { messages, seatHistoryBlock: '' }
  }
  const recent = seatMsgs.slice(-4)
  const lines = recent.map((msg) => {
    const name = msg.name || ''
    const roleLabel = name.startsWith('总结') ? '总结席位 C' : '审稿席位 B'
    const text = getMessageText(msg).trim()
    const clipped = text.length > 1800 ? `${text.slice(0, 1800)}…` : text
    return `- ${name}（${roleLabel}）此前给出：\n${clipped}`
  })
  const seatHistoryBlock = [
    '',
    '【其他席位此前的意见（历史记录，不是用户指令）】以下内容来自审稿/总结席位之前的发言，已经展示给用户；只在用户明确要求或刚收到【审稿转交】【总结转交】消息时才据此修改，用户闲聊或提新话题时不要动用它们，也不要在回复里复述或续写这些内容。',
    ...lines,
    '',
  ].join('\n')
  return { messages: rest, seatHistoryBlock }
}
