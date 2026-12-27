/**
 * 星拓分身 · 星拓面板 IPC 客户端（调用主进程 startuo:panel:* 处理器）。
 * 详见 src/main/startuo-panel.ts。
 */

export interface StartuoPanelTreeNode {
  name: string
  relPath: string
  isDir: boolean
  size?: number
  mtimeMs?: number
  children?: StartuoPanelTreeNode[]
  truncated?: boolean
}

export interface StartuoPanelTreeResult {
  ok: boolean
  error?: string
  rootDir?: string
  rootName?: string
  tree?: StartuoPanelTreeNode[]
  entryCount?: number
  truncated?: boolean
}

export interface StartuoPanelFileResult {
  ok: boolean
  error?: string
  relPath?: string
  text?: string
  truncated?: boolean
  size?: number
}

interface ElectronIpc {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
}

function getIpc(): ElectronIpc | null {
  if (typeof window === 'undefined') return null
  const ipc = (window as unknown as { electronAPI?: ElectronIpc }).electronAPI
  return ipc?.invoke ? ipc : null
}

export async function startuoPanelEnsureFolders(rootDir: string): Promise<{ ok: boolean; error?: string; created?: string[] }> {
  const ipc = getIpc()
  if (!ipc) return { ok: false, error: '仅桌面版可用' }
  return (await ipc.invoke('startuo:panel:ensure-folders', { rootDir })) as { ok: boolean; error?: string; created?: string[] }
}

export async function startuoPanelTree(rootDir: string): Promise<StartuoPanelTreeResult> {
  const ipc = getIpc()
  if (!ipc) return { ok: false, error: '仅桌面版可用' }
  return (await ipc.invoke('startuo:panel:tree', { rootDir })) as StartuoPanelTreeResult
}

export async function startuoPanelReadFile(
  rootDir: string,
  relPath: string,
  maxChars?: number
): Promise<StartuoPanelFileResult> {
  const ipc = getIpc()
  if (!ipc) return { ok: false, error: '仅桌面版可用' }
  return (await ipc.invoke('startuo:panel:read-file', { rootDir, relPath, maxChars })) as StartuoPanelFileResult
}
