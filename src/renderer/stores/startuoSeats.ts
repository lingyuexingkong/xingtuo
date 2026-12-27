import {
  createEmptyStartuoSeats,
  resolveStartuoSeats,
  STARTUO_SEAT_IDS,
  type StartuoSeatConfig,
  type StartuoSeatId,
  type StartuoSeatsSettings,
} from '@shared/startuo/seats'
import { settingsStore, useSettingsStore } from '@/stores/settingsStore'

/**
 * 星拓分身 · 三席位配置的渲染层读写入口。
 * 存储：Settings.startuoSeats（由 SettingsSchema 校验并持久化）。
 */

/** 订阅原始存储值（可能 undefined）。 */
export function useStartuoSeatsRaw(): StartuoSeatsSettings | undefined {
  return useSettingsStore((s) => s.startuoSeats)
}

/** 订阅规范化后的三席位配置（永远包含 A/B/C 三个对象）。 */
export function useStartuoSeatsResolved(): Record<StartuoSeatId, StartuoSeatConfig> {
  const raw = useStartuoSeatsRaw()
  return resolveStartuoSeats(raw)
}

/** 非 hook 版本（事件回调里用）。 */
export function getStartuoSeatsResolved(): Record<StartuoSeatId, StartuoSeatConfig> {
  return resolveStartuoSeats(settingsStore.getState().startuoSeats)
}

/** 更新某一席位的部分字段（provider / modelId / vendorName / nickname / instruction）。 */
export function updateStartuoSeat(id: StartuoSeatId, patch: Partial<StartuoSeatConfig>): void {
  settingsStore.getState().setSettings((draft) => {
    const current = (draft.startuoSeats ??= createEmptyStartuoSeats())
    for (const seatId of STARTUO_SEAT_IDS) {
      if (seatId === id) {
        current[seatId] = { ...(current[seatId] ?? {}), ...patch }
      }
    }
  })
}

/** 解绑某席位（清空模型绑定与厂商名，保留昵称/指令）。 */
export function unbindStartuoSeat(id: StartuoSeatId): void {
  settingsStore.getState().setSettings((draft) => {
    const current = (draft.startuoSeats ??= createEmptyStartuoSeats())
    for (const seatId of STARTUO_SEAT_IDS) {
      if (seatId === id) {
        const { provider: _provider, modelId: _modelId, vendorName: _vendorName, ...rest } = current[seatId] ?? {}
        current[seatId] = rest
      }
    }
  })
}
