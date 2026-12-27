import { describe, expect, test } from 'vitest'
import {
  buildStartuoIdentityBlock,
  createEmptyStartuoSeats,
  isStartuoSeatBound,
  resolveStartuoInstruction,
  resolveStartuoSeats,
  STARTUO_DEFAULT_INSTRUCTIONS,
  startuoSeatDisplayName,
  startuoSeatSignature,
  startuoSpeakerTag,
} from './startuo-seats'
import { SettingsSchema } from './settings-schema'
import { createDefaultSettings } from './settings-defaults'

describe('星拓分身三席位：显示名', () => {
  test('没起昵称时默认用厂商名：写手·豆包 / 审稿·DeepSeek / 总结·Kimi', () => {
    expect(startuoSeatDisplayName('A', { provider: 'p', modelId: 'm', vendorName: '豆包' })).toBe('写手·豆包')
    expect(startuoSeatDisplayName('B', { provider: 'p', modelId: 'm', vendorName: 'DeepSeek' })).toBe('审稿·DeepSeek')
    expect(startuoSeatDisplayName('C', { provider: 'p', modelId: 'm', vendorName: 'Kimi' })).toBe('总结·Kimi')
  })

  test('起了昵称时只用后缀：昵称「小D」→ 写手·小D（昵称优先于厂商名）', () => {
    expect(startuoSeatDisplayName('A', { nickname: '小D', vendorName: '豆包' })).toBe('写手·小D')
  })

  test('没昵称也没厂商名时可回落到外部兜底名（如会话模型名）；都没有写「未绑定」', () => {
    expect(startuoSeatDisplayName('A', {}, 'DeepSeek-V3')).toBe('写手·DeepSeek-V3')
    expect(startuoSeatDisplayName('B', {})).toBe('审稿·未绑定')
  })

  test('同厂商同型号也可复用为三个独立身份（显示名靠角色名区分）', () => {
    const seat = { provider: 'siliconflow', modelId: 'deepseek-ai/DeepSeek-V3', vendorName: 'DeepSeek' }
    expect([startuoSeatDisplayName('A', seat), startuoSeatDisplayName('B', seat), startuoSeatDisplayName('C', seat)]).toEqual([
      '写手·DeepSeek',
      '审稿·DeepSeek',
      '总结·DeepSeek',
    ])
  })

  test('发言者前缀与署名', () => {
    expect(startuoSpeakerTag('写手·豆包')).toBe('【写手·豆包】')
    expect(startuoSeatSignature('A', '写手·豆包')).toBe('写手·豆包')
    expect(startuoSeatSignature('B', '审稿·DeepSeek')).toBe('审核意见｜审稿·DeepSeek')
    expect(startuoSeatSignature('C', '总结·Kimi')).toBe('总结建议｜总结·Kimi')
  })
})

describe('星拓分身三席位：绑定与解析', () => {
  test('isStartuoSeatBound 需要 provider + modelId', () => {
    expect(isStartuoSeatBound(undefined)).toBe(false)
    expect(isStartuoSeatBound({})).toBe(false)
    expect(isStartuoSeatBound({ vendorName: '豆包' })).toBe(false)
    expect(isStartuoSeatBound({ provider: 'siliconflow', modelId: 'x' })).toBe(true)
  })

  test('resolveStartuoSeats 容忍 undefined 与缺失席位', () => {
    expect(resolveStartuoSeats(undefined)).toEqual(createEmptyStartuoSeats())
    const resolved = resolveStartuoSeats({ A: { nickname: '小D' } })
    expect(resolved).toEqual({ A: { nickname: '小D' }, B: {}, C: {} })
    expect(resolved).not.toBe(createEmptyStartuoSeats())
  })

  test('resolveStartuoInstruction：自定义优先，空则内置默认', () => {
    expect(resolveStartuoInstruction('B', {})).toBe(STARTUO_DEFAULT_INSTRUCTIONS.B)
    expect(resolveStartuoInstruction('B', { instruction: '   ' })).toBe(STARTUO_DEFAULT_INSTRUCTIONS.B)
    expect(resolveStartuoInstruction('B', { instruction: '只挑硬伤' })).toBe('只挑硬伤')
  })
})

describe('星拓分身三席位：身份块（每个模型都知道自己是谁、房间里有谁）', () => {
  const seats = {
    A: { provider: 'p', modelId: 'a', vendorName: '豆包' },
    B: { provider: 'p', modelId: 'b', vendorName: 'DeepSeek' },
    C: { provider: 'p', modelId: 'c', vendorName: 'Kimi' },
  }

  test('审稿的身份块：自己的名字、角色、席位 + 房间成员包含写手/审稿/总结/用户', () => {
    const block = buildStartuoIdentityBlock({ id: 'B', seats })
    expect(block).toContain('你是「审稿·DeepSeek」')
    expect(block).toContain('审稿')
    expect(block).toContain('（B 席位）')
    expect(block).toContain('写手·豆包（对话席位 A，执笔）')
    expect(block).toContain('审稿·DeepSeek（审核席位 B，审稿）')
    expect(block).toContain('总结·Kimi（总结席位 C，总结/建议）')
    expect(block).toContain('用户（人）')
    expect(block).toContain('仅当前待审稿 + 你自己的审核线')
    expect(block).toContain('审核意见｜审稿·DeepSeek')
  })

  test('总结的身份块写明是一次性请求、无历史上下文', () => {
    const block = buildStartuoIdentityBlock({ id: 'C', seats })
    expect(block).toContain('你是「总结·Kimi」')
    expect(block).toContain('一次性请求')
    expect(block).toContain('总结建议｜总结·Kimi')
  })

  test('写手的身份块写明可见完整对话 + 可读写星拓面板', () => {
    const block = buildStartuoIdentityBlock({ id: 'A', seats })
    expect(block).toContain('你是「写手·豆包」')
    expect(block).toContain('完整对话')
    expect(block).toContain('星拓面板')
  })

  test('支持自定义可见范围；兜底名可传入', () => {
    const block = buildStartuoIdentityBlock({
      id: 'B',
      seats: { A: {}, B: { nickname: '小审' }, C: {} },
      fallbackNames: { A: '会话模型X', C: 'Kimi' },
      visibleScope: '只看待审稿',
    })
    expect(block).toContain('你是「审稿·小审」')
    expect(block).toContain('写手·会话模型X（对话席位 A，执笔）')
    expect(block).toContain('总结·Kimi（总结席位 C，总结/建议）')
    expect(block).toContain('【你的可见范围】只看待审稿')
  })
})

describe('星拓分身三席位：SettingsSchema 持久化', () => {
  test('SettingsSchema 解析后保留 startuoSeats；非法值回落 undefined', () => {
    const parsed = SettingsSchema.parse({
      ...createDefaultSettings(),
      startuoSeats: {
        A: { nickname: '小D', provider: 'siliconflow', modelId: 'deepseek-ai/DeepSeek-V3', vendorName: 'DeepSeek' },
        B: { provider: 'p', modelId: 'b' },
      },
    })
    expect(parsed.startuoSeats?.A?.nickname).toBe('小D')
    expect(parsed.startuoSeats?.A?.provider).toBe('siliconflow')
    expect(parsed.startuoSeats?.B?.modelId).toBe('b')
    expect(parsed.startuoSeats?.C).toBeUndefined()

    const broken = SettingsSchema.parse({ ...createDefaultSettings(), startuoSeats: 'oops' as unknown })
    expect(broken.startuoSeats).toBeUndefined()
  })
})
