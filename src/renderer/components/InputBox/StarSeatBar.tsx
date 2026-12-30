import { Button, Popover, Stack, Switch, Text, TextInput, Textarea, Tooltip, UnstyledButton } from '@mantine/core'
import { IconClipboardText, IconPencil, IconPlus, IconShieldCheck, type IconProps } from '@tabler/icons-react'
import {
  type ComponentType,
  type FC,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useMemo,
  useRef,
  useState,
} from 'react'
import { JK_PAGE_NAMES } from '@/analytics/jk-events'
import { useProviders } from '@/hooks/useProviders'
import {
  isStartuoSeatBound,
  STARTUO_ROLE_LABELS,
  startuoSeatDisplayName,
  type StartuoSeatConfig,
  type StartuoSeatId,
} from '@shared/startuo/seats'
import { unbindStartuoSeat, updateStartuoSeat, useStartuoSeatsResolved } from '@/stores/startuoSeats'
import * as toastActions from '@/stores/toastActions'
import ModelSelectorV2 from '../ModelSelectorV2'
import type { ModelSelectorController } from '../ModelSelectorV2/types'

/**
 * 星拓分身 · 三席位胶囊条（输入框工具栏右组）：
 *   写手（A，常驻激活）｜ 审稿（B，点将）｜ 总结（C，点将）
 * 每个胶囊左右两半：
 *   - 左半「角色·昵称」：左键 = 触发该席位；右键 = 打开席位设置（换模型/改昵称/改指令）
 *   - 右半「上下文占比」：左键 = 压缩（写手走原生手动压缩、审稿压缩审核线；总结为无状态席位，仅提示）
 * 换模型复用 Chatbox 原生 ModelSelectorV2（与原来输入框右下角的模型下拉是同一个组件）。
 * 设计见 D:\玲跃改造\星拓分身\P0-设计-v2-三胶囊与星拓面板.md
 */

export interface StarSeatBarProps {
  /** 写手未单独绑定模型时的兜底显示名（通常为当前会话模型显示名） */
  aFallbackModelName?: string
  /** 写手上下文占比 %（null = 未知/估算中） */
  aPercent: number | null
  /** 审稿审核线上下文占比 %（null = 未知；第 3 刀接入） */
  bPercent?: number | null
  compact?: boolean
  /** 左键点写手左半：激活写手为当前发言对象 */
  onActivateA?: () => void
  /** 星拓分身：选定写手（A）模型后回调——写手席位就是主对话模型，需要同步给会话/默认模型。
   *  返回 false 表示用户取消了切换（如确认改模弹窗点了取消），此时不改写手席位，保持与会话模型一致。 */
  onPickWriterModel?: (provider: string, modelId: string) => boolean | Promise<boolean>
  /** 左键点写手右半：压缩写手上下文（原生手动压缩） */
  onCompressA?: () => void
  /** 左键点审稿左半：让审稿审当前稿 */
  onTriggerB?: () => void
  /** 左键点总结左半：让总结读星拓面板并给建议 */
  onTriggerC?: () => void
  /** 左键点审稿右半：压缩审稿审核线 */
  onCompressB?: () => void
  /** 写手右半的 Token 使用量估算面板数据（右键任意席位的右半弹出） */
  stats?: {
    currentInputTokens?: number
    contextTokens?: number
    messageCount?: number
    totalTokens?: number
    contextWindow?: number
    autoCompactionEnabled?: boolean
    isCompacting?: boolean
    onAutoCompactionChange?: (enabled: boolean) => void
  }
  /** 审稿审核线统计（右键审稿右半） */
  bStats?: { tokens: number | null; entries: number | null; contextWindow: number | null }
  /** 总结席位模型窗口（右键总结右半） */
  cContextWindow?: number | null
}

const SEAT_ORDER: StartuoSeatId[] = ['A', 'B', 'C']

const SEAT_ICONS: Record<StartuoSeatId, ComponentType<IconProps>> = {
  A: IconPencil,
  B: IconShieldCheck,
  C: IconClipboardText,
}

const SEAT_TOOLTIPS: Record<StartuoSeatId, string> = {
  A: '写手：左键激活写手 ｜ 右键换模型/改昵称 ｜ 左键右半压缩上下文 ｜ 右键右半看 token 统计',
  B: '审稿：左键让审稿审核当前稿 ｜ 右键换模型/改昵称 ｜ 左键右半压缩审核线',
  C: '总结：左键让总结读星拓面板并给建议 ｜ 右键换模型/改昵称',
}

function formatStatTokens(n: number | undefined): string {
  if (n === undefined || n === null || !Number.isFinite(n)) return '—'
  if (n >= 1_000_000) return `~${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `~${Math.round(n / 1_000)}K`
  return String(Math.round(n))
}

const StatsRow: FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="flex items-center justify-between text-xs">
    <span className="text-[var(--chatbox-tint-secondary)]">{label}</span>
    <span className="font-mono text-[var(--chatbox-tint-secondary)]">{value}</span>
  </div>
)

/** 各席位胶囊外观（描边/填充/文字色） */
const SEAT_STYLES: Record<StartuoSeatId, { box: string; left: string; divider: string; right: string }> = {
  A: {
    box: 'border-transparent bg-[var(--chatbox-background-brand-primary)] text-white',
    left: 'hover:bg-[var(--chatbox-background-brand-primary-hover)]',
    divider: 'border-white/25',
    right: 'hover:bg-white/15',
  },
  B: {
    box: 'border border-amber-500/70 bg-amber-50/70 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300',
    left: 'hover:bg-amber-100/80 dark:hover:bg-amber-500/20',
    divider: 'border-amber-500/40',
    right: 'hover:bg-amber-100/80 dark:hover:bg-amber-500/20',
  },
  C: {
    box: 'border border-violet-500/70 bg-violet-50/70 text-violet-700 dark:bg-violet-500/10 dark:text-violet-300',
    left: 'hover:bg-violet-100/80 dark:hover:bg-violet-500/20',
    divider: 'border-violet-500/40',
    right: 'hover:bg-violet-100/80 dark:hover:bg-violet-500/20',
  },
}

interface ProviderLike {
  id: string
  name?: string
  models?: Array<{ modelId: string; nickname?: string }>
}

const SeatSettingsPanel: FC<{
  id: StartuoSeatId
  seat: StartuoSeatConfig
  onPickModel: () => void
  onDone: () => void
}> = ({ id, seat, onPickModel, onDone }) => {
  const role = STARTUO_ROLE_LABELS[id]
  const bound = isStartuoSeatBound(seat)
  const [nickname, setNickname] = useState(seat.nickname ?? '')
  const [instruction, setInstruction] = useState(seat.instruction ?? '')

  const commitNickname = () => {
    const trimmed = nickname.trim()
    if ((seat.nickname ?? '') !== trimmed) {
      updateStartuoSeat(id, { nickname: trimmed || undefined })
    }
  }
  const commitInstruction = () => {
    const trimmed = instruction.trim()
    if ((seat.instruction ?? '') !== trimmed) {
      updateStartuoSeat(id, { instruction: trimmed || undefined })
    }
  }

  return (
    <Stack gap="xs">
      <Text fw={600} size="sm">
        {role}席位设置
      </Text>
      <TextInput
        size="xs"
        label={`昵称（显示为「${role}·昵称」；留空用模型名）`}
        placeholder="例如：小D"
        value={nickname}
        onChange={(event) => setNickname(event.currentTarget.value)}
        onBlur={commitNickname}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            commitNickname()
          }
        }}
      />
      <div>
        <Text size="xs" fw={500} mb={4}>
          {role}大模型
        </Text>
        <div className="flex items-center gap-2">
          <UnstyledButton
            data-testid={`startuo-seat-${id}-pick-model`}
            onClick={() => {
              commitNickname()
              commitInstruction()
              onPickModel()
            }}
            className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md border border-solid border-[var(--chatbox-border-primary)] px-2 py-1.5 text-xs transition-colors hover:bg-[var(--chatbox-background-tertiary)]"
          >
            <span className="truncate">
              {bound ? `${seat.vendorName || seat.provider} · ${seat.modelId}` : '选择模型（任意厂商/型号，三席位可复用同一模型）'}
            </span>
            <span className="shrink-0 text-[var(--chatbox-tint-tertiary)]">{bound ? '更换' : '选择'}</span>
          </UnstyledButton>
          {bound && (
            <Button
              size="compact-xs"
              variant="subtle"
              color="red"
              onClick={() => {
                unbindStartuoSeat(id)
              }}
            >
              解绑
            </Button>
          )}
        </div>
      </div>
      <Textarea
        size="xs"
        label="角色指令（留空使用内置默认指令）"
        placeholder="留空使用内置默认指令"
        autosize
        minRows={3}
        maxRows={8}
        value={instruction}
        onChange={(event) => setInstruction(event.currentTarget.value)}
        onBlur={commitInstruction}
      />
      <Text size="xs" c="chatbox-tertiary">
        当前显示名：{startuoSeatDisplayName(id, seat)}
      </Text>
      <div className="flex items-center justify-end">
        <Button
          size="compact-xs"
          variant="light"
          onClick={() => {
            commitNickname()
            commitInstruction()
            onDone()
          }}
        >
          完成
        </Button>
      </div>
    </Stack>
  )
}

const StarSeatBar: FC<StarSeatBarProps> = ({
  aFallbackModelName,
  aPercent,
  bPercent = null,
  compact = false,
  onActivateA,
  onPickWriterModel,
  onCompressA,
  onTriggerB,
  onTriggerC,
  onCompressB,
  stats,
  bStats,
  cContextWindow,
}) => {
  const seats = useStartuoSeatsResolved()
  const [openSeat, setOpenSeat] = useState<StartuoSeatId | null>(null)
  const [pickerSeat, setPickerSeat] = useState<StartuoSeatId | null>(null)
  const pickerSeatRef = useRef<StartuoSeatId | null>(null)
  const [statsOpenA, setStatsOpenA] = useState(false)
  const [infoSeat, setInfoSeat] = useState<StartuoSeatId | null>(null)
  const pickerRef = useRef<ModelSelectorController>(null)
  const { providers } = useProviders()

  const providerList = providers as unknown as ProviderLike[]

  const openModelPicker = useCallback((id: StartuoSeatId) => {
    setOpenSeat(null)
    pickerSeatRef.current = id
    setPickerSeat(id)
    // 等弹层关闭后再打开原生模型选择器，避免焦点/点击外部互相打架
    window.setTimeout(() => {
      pickerRef.current?.open()
    }, 80)
  }, [])

  const handlePickModel = useCallback(
    async (provider: string, model: string) => {
      const id = pickerSeatRef.current
      pickerSeatRef.current = null
      setPickerSeat(null)
      if (!id) {
        return
      }
      // 星拓分身：写手（A）就是主对话模型——先同步会话模型（可能弹「切换模型」确认），
      // 取消则不改席位，避免胶囊显示的模型与实际生成用的会话模型不一致。
      if (id === 'A' && onPickWriterModel) {
        const applied = await onPickWriterModel(provider, model)
        if (applied === false) {
          return
        }
      }
      const providerInfo = providerList.find((p) => p.id === provider)
      const vendorName = providerInfo?.name?.trim() || provider
      updateStartuoSeat(id, { provider, modelId: model, vendorName })
      // 选完模型回到该席位的设置弹层，方便继续改昵称/角色指令（稍延迟，避开下拉关闭的点击事件）
      window.setTimeout(() => setOpenSeat(id), 150)
    },
    [providerList, onPickWriterModel]
  )

  const percentInfo: Record<StartuoSeatId, { text: string; warn: boolean }> = useMemo(
    () => ({
      A: {
        text: aPercent == null ? '—' : `${aPercent}%`,
        warn: aPercent != null && aPercent >= 80,
      },
      B: {
        text: bPercent == null ? '—' : `${bPercent}%`,
        warn: bPercent != null && bPercent >= 80,
      },
      C: {
        text: '—',
        warn: false,
      },
    }),
    [aPercent, bPercent]
  )

  return (
    <div className="relative flex min-w-0 items-center gap-1.5" data-testid="startuo-seat-bar">
      {SEAT_ORDER.map((id) => {
        const seat = seats[id]
        const bound = isStartuoSeatBound(seat)
        const role = STARTUO_ROLE_LABELS[id]
        // 写手未单独绑定模型时用会话模型兜底（原生行为）；审稿/总结未绑定则显示虚线胶囊
        const displayName =
          id === 'A' ? startuoSeatDisplayName('A', seat, aFallbackModelName) : startuoSeatDisplayName(id, seat)
        const hasCustomName = Boolean(seat.nickname?.trim() || seat.vendorName?.trim())
        const Icon = SEAT_ICONS[id]
        const styles = SEAT_STYLES[id]

        const handleLeftClick = () => {
          if (id !== 'A' && !bound) {
            setOpenSeat(id)
            return
          }
          if (id === 'A') {
            onActivateA?.()
          } else if (id === 'B') {
            onTriggerB?.()
          } else {
            onTriggerC?.()
          }
        }

        const handleLeftContextMenu = (event: ReactMouseEvent) => {
          event.preventDefault()
          setOpenSeat(id)
        }

        const handleRightClick = () => {
          if (id === 'C') {
            toastActions.add('总结席位是一次性无状态请求，无需压缩')
            return
          }
          if (id === 'A') {
            if (onCompressA) {
              onCompressA()
            } else {
              toastActions.add('新对话还没有可压缩的上下文')
            }
            return
          }
          if (onCompressB) {
            onCompressB()
          } else {
            toastActions.add('审稿审核线压缩将在下一刀接入')
          }
        }

        const unboundLabel = hasCustomName ? displayName : compact ? role : `绑定${role}`

        const unboundPill = (
          <UnstyledButton
            data-testid={`startuo-seat-${id}`}
            aria-label={`绑定${role}模型`}
            onClick={() => setOpenSeat(id)}
            onContextMenu={(event) => {
              event.preventDefault()
              setOpenSeat(id)
            }}
            className="flex h-7 shrink-0 items-center gap-1 rounded-full border border-dashed border-[var(--chatbox-border-secondary)] px-2.5 text-xs text-[var(--chatbox-tint-tertiary)] transition-colors hover:bg-[var(--chatbox-background-tertiary)]"
          >
            {hasCustomName ? (
              <Icon size={13} strokeWidth={1.8} className="shrink-0" />
            ) : (
              <IconPlus size={12} strokeWidth={1.8} />
            )}
            <span className="max-w-[110px] truncate whitespace-nowrap">{unboundLabel}</span>
          </UnstyledButton>
        )

        const rightButtonClass = `flex min-w-[34px] items-center justify-center border-l px-2 text-xs tabular-nums transition-colors ${styles.divider} ${styles.right} ${
          percentInfo[id].warn ? 'font-semibold text-[var(--chatbox-tint-error)]' : ''
        }`

        // 三席位右半右键统一弹「Token 使用量估算」面板：A=会话上下文；B=审核线；C=无状态（—）
        const seatStatsView =
          id === 'A'
            ? {
                currentInputTokens: stats?.currentInputTokens,
                contextTokens: stats?.contextTokens,
                messageCount: stats?.messageCount,
                totalTokens: stats?.totalTokens,
                contextWindow: stats?.contextWindow,
              }
            : id === 'B'
              ? {
                  currentInputTokens: undefined,
                  contextTokens: bStats?.tokens ?? undefined,
                  messageCount: bStats?.entries ?? undefined,
                  totalTokens: bStats?.tokens ?? undefined,
                  contextWindow: bStats?.contextWindow ?? undefined,
                }
              : {
                  currentInputTokens: undefined,
                  contextTokens: undefined,
                  messageCount: undefined,
                  totalTokens: undefined,
                  contextWindow: cContextWindow ?? undefined,
                }
        const seatNote =
          id === 'A'
            ? '左键右半 = 压缩对话（已绑总结席位时用总结模型做摘要）；右键右半 = 本面板（估算值）'
            : id === 'B'
              ? '审稿只看：本轮待审稿 + 自己历次审过的稿与意见（不读闲聊）。左键右半 = 用总结席位压缩审核线。'
              : '总结每次点击都是全新请求、不留上下文（无状态），所以上下文占比永远为 —，无需压缩（自动压缩开关在写手/审稿的右半右键面板里设置，作用于会话上下文）。'

        return (
          <Popover
            key={id}
            opened={openSeat === id}
            onChange={(opened) => setOpenSeat(opened ? id : null)}
            position="top-end"
            width={330}
            shadow="md"
            offset={8}
            withinPortal
          >
            <Popover.Target>
              <div className="shrink-0">
                {id !== 'A' && !bound ? (
                  unboundPill
                ) : (
                  <div
                    className={`flex h-7 items-stretch overflow-hidden rounded-full ${styles.box}`}
                    data-testid={`startuo-seat-${id}`}
                  >
                    <Tooltip label={SEAT_TOOLTIPS[id]} withArrow position="top" openDelay={400}>
                      <UnstyledButton
                        data-testid={`startuo-seat-${id}-left`}
                        aria-label={displayName}
                        onClick={handleLeftClick}
                        onContextMenu={handleLeftContextMenu}
                        className={`flex items-center gap-1 rounded-l-full pl-2.5 pr-2 text-xs font-medium transition-colors ${styles.left} ${
                          compact ? 'max-w-[86px]' : 'max-w-[150px]'
                        }`}
                      >
                        <Icon size={13} strokeWidth={1.8} className="shrink-0" />
                        <span className="truncate whitespace-nowrap">{displayName}</span>
                      </UnstyledButton>
                    </Tooltip>
                    <Popover
                      opened={id === 'A' ? statsOpenA : infoSeat === id}
                      onChange={(opened) => {
                        if (id === 'A') {
                          setStatsOpenA(opened)
                        } else {
                          setInfoSeat(opened ? id : null)
                        }
                      }}
                      position="top-end"
                      width={270}
                      shadow="md"
                      offset={8}
                      withinPortal
                    >
                      <Popover.Target>
                        <UnstyledButton
                          data-testid={`startuo-seat-${id}-right`}
                          aria-label={`${role}上下文占比（右键看统计）`}
                          onClick={handleRightClick}
                          onContextMenu={(event) => {
                            event.preventDefault()
                            if (id === 'A') {
                              setStatsOpenA(true)
                            } else {
                              setInfoSeat(id)
                            }
                          }}
                          className={rightButtonClass}
                        >
                          {percentInfo[id].text}
                        </UnstyledButton>
                      </Popover.Target>
                      <Popover.Dropdown p="sm">
                        <Stack gap={5}>
                          <Text fw={600} size="xs">
                            Token 使用量估算{id === 'A' ? '' : `（${role}席位）`}
                          </Text>
                          <StatsRow label="当前输入" value={formatStatTokens(seatStatsView.currentInputTokens)} />
                          <StatsRow label="上下文" value={formatStatTokens(seatStatsView.contextTokens)} />
                          <StatsRow
                            label="上下文消息数"
                            value={seatStatsView.messageCount != null ? String(seatStatsView.messageCount) : '—'}
                          />
                          <StatsRow label="总计" value={formatStatTokens(seatStatsView.totalTokens)} />
                          <StatsRow
                            label="模型限制"
                            value={
                              seatStatsView.contextWindow // formatStatTokens handles undefined → —
                                ? formatStatTokens(seatStatsView.contextWindow)
                                : '—'
                            }
                          />
                          {id !== 'C' && (
                            <div className="flex items-center justify-between pt-1">
                              <Text size="xs">自动压缩（本会话）</Text>
                              <Switch
                                size="xs"
                                checked={Boolean(stats?.autoCompactionEnabled)}
                                disabled={!stats?.onAutoCompactionChange || Boolean(stats?.isCompacting)}
                                onChange={(event) => stats?.onAutoCompactionChange?.(event.currentTarget.checked)}
                              />
                            </div>
                          )}
                          <Text size="10px" c="chatbox-tertiary">
                            {seatNote}
                          </Text>
                        </Stack>
                      </Popover.Dropdown>
                    </Popover>
                  </div>
                )}
              </div>
            </Popover.Target>
            <Popover.Dropdown p="sm">
              <SeatSettingsPanel
                id={id}
                seat={seat}
                onPickModel={() => openModelPicker(id)}
                onDone={() => setOpenSeat(null)}
              />
            </Popover.Dropdown>
          </Popover>
        )
      })}

      {/* 原生模型选择器：设置弹层里点「选择模型/更换」后由它弹出（与 Chatbox 原模型下拉完全一致） */}
      <ModelSelectorV2
        controllerRef={pickerRef}
        onSelect={handlePickModel}
        selectedProviderId={pickerSeat ? seats[pickerSeat].provider : undefined}
        selectedModelId={pickerSeat ? seats[pickerSeat].modelId : undefined}
        pageName={JK_PAGE_NAMES.CHAT_PAGE}
        position="top-end"
        transitionProps={{
          transition: 'fade-up',
          duration: 200,
        }}
      >
        <span
          data-testid="startuo-seat-model-picker-anchor"
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 h-1 w-1 opacity-0"
        />
      </ModelSelectorV2>
    </div>
  )
}

export default StarSeatBar
