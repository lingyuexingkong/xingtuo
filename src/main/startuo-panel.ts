import { ipcMain } from 'electron'
import * as fs from 'node:fs'
import * as path from 'node:path'

/**
 * 星拓分身 · 星拓面板（授权工作目录）只读读取 IPC。
 * P0 只提供「读面板内容」给总结席位（总结只读不写）；写权限仍走 Chatbox 原有工作模式工具（写手）。
 * 路径安全：所有相对路径解析后必须位于 rootDir 内；拒绝 `..` 越界。
 */

export const STARTUO_PANEL_CHANNELS = {
  readContent: 'startuo:panel:read-content',
  tree: 'startuo:panel:tree',
  readFile: 'startuo:panel:read-file',
  ensureFolders: 'startuo:panel:ensure-folders',
} as const

/** 星拓分身：授权工作目录后自动创建的四个子目录（课题案卷骨架）。 */
export const STARTUO_PANEL_FOLDERS = ['项目目录', '项目方案', '执行进度', '备份'] as const

const MAX_FILES = 300
const MAX_DEPTH = 4
const MAX_FILE_BYTES = 512 * 1024
const TEXT_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.json',
  '.jsonl',
  '.yml',
  '.yaml',
  '.csv',
  '.tsv',
  '.tex',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.py',
  '.html',
  '.css',
])
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'build', '__pycache__', '.next', '.cache'])

export interface StartuoPanelReadRequest {
  rootDir: string
  /** 最多返回的正文字符数（默认 30000） */
  maxChars?: number
}

export interface StartuoPanelReadResult {
  ok: boolean
  error?: string
  rootDir?: string
  /** 目录树（相对路径列表，文件以相对路径表示，目录以 `dir/` 表示） */
  tree?: string[]
  /** 汇总的文本内容（带 `=== 相对路径 ===` 分隔），不超过 maxChars */
  text?: string
  /** 实际收录的文件数 */
  fileCount?: number
  /** 因预算被截断的文件数 */
  truncatedFiles?: number
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rootResolved = path.resolve(root)
  const candidateResolved = path.resolve(candidate)
  const rel = path.relative(rootResolved, candidateResolved)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

interface WalkEntry {
  relPath: string
  absPath: string
  isDir: boolean
  size: number
}

function walk(rootDir: string): { tree: string[]; files: WalkEntry[]; truncated: boolean } {
  const tree: string[] = []
  const files: WalkEntry[] = []
  let truncated = false

  const visit = (dir: string, depth: number) => {
    if (depth > MAX_DEPTH || files.length >= MAX_FILES) {
      truncated = true
      return
    }
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    for (const entry of entries) {
      if (files.length >= MAX_FILES) {
        truncated = true
        return
      }
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue
      const absPath = path.join(dir, entry.name)
      if (!isInsideRoot(rootDir, absPath)) continue
      let stat: fs.Stats
      try {
        stat = fs.lstatSync(absPath)
      } catch {
        continue
      }
      if (stat.isSymbolicLink()) continue
      const relPath = path.relative(rootDir, absPath).split(path.sep).join('/')
      if (stat.isDirectory()) {
        tree.push(`${relPath}/`)
        visit(absPath, depth + 1)
      } else if (stat.isFile()) {
        tree.push(relPath)
        files.push({ relPath, absPath, isDir: false, size: stat.size })
      }
    }
  }

  visit(rootDir, 0)
  return { tree, files, truncated }
}

export function readStartuoPanelContent(request: StartuoPanelReadRequest): StartuoPanelReadResult {
  const rawRoot = request?.rootDir?.trim()
  if (!rawRoot) {
    return { ok: false, error: '未授权工作目录（先在「工作模式 / 工作目录」里授权一个文件夹）' }
  }
  const rootDir = path.resolve(rawRoot)
  let stat: fs.Stats
  try {
    stat = fs.statSync(rootDir)
  } catch {
    return { ok: false, error: `工作目录不存在：${rootDir}` }
  }
  if (!stat.isDirectory()) {
    return { ok: false, error: `工作目录不是文件夹：${rootDir}` }
  }

  const maxChars = Math.max(1000, Math.min(200000, request.maxChars ?? 30000))
  const { tree, files, truncated } = walk(rootDir)

  const parts: string[] = []
  let used = 0
  let included = 0
  let truncatedFiles = 0
  for (const file of files) {
    const ext = path.extname(file.relPath).toLowerCase()
    if (!TEXT_EXTENSIONS.has(ext)) continue
    if (file.size > MAX_FILE_BYTES) {
      truncatedFiles += 1
      continue
    }
    if (used >= maxChars) {
      truncatedFiles += 1
      continue
    }
    try {
      const content = fs.readFileSync(file.absPath, 'utf8')
      const remaining = maxChars - used
      const piece = content.length > remaining ? `${content.slice(0, remaining)}\n…（已截断）` : content
      const block = `=== ${file.relPath} ===\n${piece}\n`
      parts.push(block)
      used += block.length
      included += 1
      if (content.length > remaining) truncatedFiles += 1
    } catch {
      // 读取失败的文件跳过，不影响整体
    }
  }

  return {
    ok: true,
    rootDir,
    tree: truncated ? [...tree, '…（目录/文件过多，已截断）'] : tree,
    text: parts.join('\n'),
    fileCount: included,
    truncatedFiles,
  }
}

export function registerStartuoPanelHandlers(): void {
  ipcMain.handle(STARTUO_PANEL_CHANNELS.readContent, async (_event, request: StartuoPanelReadRequest) => {
    try {
      return readStartuoPanelContent(request)
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      } satisfies StartuoPanelReadResult
    }
  })
  ipcMain.handle(STARTUO_PANEL_CHANNELS.tree, async (_event, request: { rootDir: string }) => {
    try {
      return readStartuoPanelTree(request?.rootDir || '')
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle(
    STARTUO_PANEL_CHANNELS.readFile,
    async (_event, request: { rootDir: string; relPath: string; maxChars?: number }) => {
      try {
        return readStartuoPanelFile(request?.rootDir || '', request?.relPath || '', request?.maxChars)
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
  )
  ipcMain.handle(STARTUO_PANEL_CHANNELS.ensureFolders, async (_event, request: { rootDir: string }) => {
    try {
      return ensureStartuoPanelFolders(request?.rootDir || '')
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
}

// ===== 第 4 刀：星拓面板（右侧抽屉）用到的：文件树 / 文本预览 / 自动建四目录 =====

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

const TREE_MAX_DEPTH = 6
const TREE_MAX_ENTRIES = 500

function resolveRootDir(rawRoot: string): { ok: true; rootDir: string } | { ok: false; error: string } {
  const trimmed = (rawRoot || '').trim()
  if (!trimmed) {
    return { ok: false, error: '未授权工作目录（先在「工作模式 / 工作目录」里授权一个文件夹）' }
  }
  const rootDir = path.resolve(trimmed)
  try {
    const stat = fs.statSync(rootDir)
    if (!stat.isDirectory()) return { ok: false, error: `工作目录不是文件夹：${rootDir}` }
  } catch {
    return { ok: false, error: `工作目录不存在：${rootDir}` }
  }
  return { ok: true, rootDir }
}

export function readStartuoPanelTree(rawRoot: string): StartuoPanelTreeResult {
  const resolved = resolveRootDir(rawRoot)
  if (!resolved.ok) return { ok: false, error: resolved.error }
  const { rootDir } = resolved
  let entryCount = 0
  let truncated = false

  const build = (dir: string, depth: number): StartuoPanelTreeNode[] => {
    if (depth > TREE_MAX_DEPTH) {
      truncated = true
      return []
    }
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return []
    }
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    const nodes: StartuoPanelTreeNode[] = []
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      if (entry.name === 'node_modules') continue
      if (entryCount >= TREE_MAX_ENTRIES) {
        truncated = true
        break
      }
      const absPath = path.join(dir, entry.name)
      if (!isInsideRoot(rootDir, absPath)) continue
      let stat: fs.Stats
      try {
        stat = fs.lstatSync(absPath)
      } catch {
        continue
      }
      if (stat.isSymbolicLink()) continue
      const relPath = path.relative(rootDir, absPath).split(path.sep).join('/')
      if (stat.isDirectory()) {
        entryCount += 1
        nodes.push({
          name: entry.name,
          relPath,
          isDir: true,
          mtimeMs: stat.mtimeMs,
          children: build(absPath, depth + 1),
        })
      } else if (stat.isFile()) {
        entryCount += 1
        nodes.push({
          name: entry.name,
          relPath,
          isDir: false,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        })
      }
    }
    return nodes
  }

  return {
    ok: true,
    rootDir,
    rootName: path.basename(rootDir),
    tree: build(rootDir, 0),
    entryCount,
    truncated,
  }
}

export interface StartuoPanelFileResult {
  ok: boolean
  error?: string
  relPath?: string
  text?: string
  truncated?: boolean
  size?: number
}

export function readStartuoPanelFile(rawRoot: string, relPath: string, maxChars = 200000): StartuoPanelFileResult {
  const resolved = resolveRootDir(rawRoot)
  if (!resolved.ok) return { ok: false, error: resolved.error }
  const { rootDir } = resolved
  const cleanRel = (relPath || '').trim()
  if (!cleanRel || cleanRel.includes('\u0000')) return { ok: false, error: '无效的文件路径' }
  const absPath = path.resolve(rootDir, cleanRel)
  if (!isInsideRoot(rootDir, absPath)) return { ok: false, error: '路径超出授权目录范围' }
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(absPath)
  } catch {
    return { ok: false, error: '文件不存在' }
  }
  if (stat.isSymbolicLink()) return { ok: false, error: '不预览符号链接' }
  if (!stat.isFile()) return { ok: false, error: '不是文件' }
  const MAX_PREVIEW_BYTES = 2 * 1024 * 1024
  if (stat.size > MAX_PREVIEW_BYTES) {
    return { ok: false, error: `文件太大（${(stat.size / 1024 / 1024).toFixed(1)} MB），暂不支持预览` }
  }
  let buf: Buffer
  try {
    buf = fs.readFileSync(absPath)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  // 二进制探测：前 8KB 里出现 NUL 字节就当二进制
  const head = buf.subarray(0, Math.min(buf.length, 8192))
  if (head.includes(0)) {
    return { ok: false, error: '这是二进制/非文本文件，无法预览（可去文件夹用默认程序打开）' }
  }
  const fullText = buf.toString('utf8')
  const limit = Math.max(1000, Math.min(2000000, maxChars))
  const truncated = fullText.length > limit
  return {
    ok: true,
    relPath: cleanRel,
    text: truncated ? fullText.slice(0, limit) : fullText,
    truncated,
    size: stat.size,
  }
}

export function ensureStartuoPanelFolders(rawRoot: string): { ok: boolean; error?: string; created?: string[]; rootDir?: string } {
  const resolved = resolveRootDir(rawRoot)
  if (!resolved.ok) return { ok: false, error: resolved.error }
  const { rootDir } = resolved
  const created: string[] = []
  for (const folder of STARTUO_PANEL_FOLDERS) {
    const dir = path.join(rootDir, folder)
    if (!isInsideRoot(rootDir, dir)) continue
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true })
      created.push(folder)
    }
  }
  return { ok: true, rootDir, created }
}
