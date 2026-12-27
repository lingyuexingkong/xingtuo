import { Button, Drawer, Flex, Loader, ScrollArea, Stack, Text, UnstyledButton } from '@mantine/core'
import {
  IconBook,
  IconChevronDown,
  IconChevronRight,
  IconFile,
  IconFolder,
  IconFolderOpen,
  IconRefresh,
} from '@tabler/icons-react'
import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { useWorkingDirectoriesState } from '@/components/InputBox/useAgentModeSettingsState'
import { IconButton } from '@/components/common/IconButton'
import {
  startuoPanelEnsureFolders,
  startuoPanelReadFile,
  startuoPanelTree,
  type StartuoPanelTreeNode,
} from '@/packages/startuo/panel-client'

/**
 * 星拓分身 · 星拓面板（右上角按钮 + 右侧抽屉）：
 * 只读浏览授权工作目录（= 课题案卷真文件夹），授权/打开时自动创建四个子目录：
 * 项目目录 / 项目方案 / 执行进度 / 备份。写权限只给写手（走 Chatbox 工作模式工具），这里只读。
 */

function formatBytes(size?: number): string {
  if (size == null) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

function formatTime(ms?: number): string {
  if (!ms) return ''
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

interface PreviewState {
  relPath: string
  loading?: boolean
  text?: string
  truncated?: boolean
  error?: string
}

export default function StartuoPanelButton({ sessionId }: { sessionId: string }) {
  const { workingDirectories } = useWorkingDirectoriesState(sessionId)
  const [opened, setOpened] = useState(false)
  const [rootDir, setRootDir] = useState<string | undefined>(undefined)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tree, setTree] = useState<StartuoPanelTreeNode[]>([])
  const [truncated, setTruncated] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [preview, setPreview] = useState<PreviewState | null>(null)

  // 打开面板时选定目录：优先沿用上次的（若仍在授权列表里），否则取第一个授权目录
  useEffect(() => {
    if (!opened) return
    setRootDir((prev) => (prev && workingDirectories.includes(prev) ? prev : workingDirectories[0]))
  }, [opened, workingDirectories])

  const load = useCallback(async (dir: string) => {
    setLoading(true)
    setError(null)
    setPreview(null)
    try {
      // 授权目录 → 幂等创建四个子目录（项目目录 / 项目方案 / 执行进度 / 备份）
      await startuoPanelEnsureFolders(dir)
      const res = await startuoPanelTree(dir)
      if (!res.ok) {
        setError(res.error || '读取文件树失败')
        setTree([])
        setTruncated(false)
        return
      }
      setTree(res.tree || [])
      setTruncated(Boolean(res.truncated))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setTree([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (opened && rootDir) {
      void load(rootDir)
    }
  }, [opened, rootDir, load])

  const toggleDir = useCallback((relPath: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(relPath)) next.delete(relPath)
      else next.add(relPath)
      return next
    })
  }, [])

  const openFile = useCallback(
    async (node: StartuoPanelTreeNode) => {
      if (!rootDir) return
      setPreview({ relPath: node.relPath, loading: true })
      try {
        const res = await startuoPanelReadFile(rootDir, node.relPath, 200000)
        if (!res.ok) {
          setPreview({ relPath: node.relPath, error: res.error || '读取失败' })
          return
        }
        setPreview({ relPath: node.relPath, text: res.text || '', truncated: Boolean(res.truncated) })
      } catch (e) {
        setPreview({ relPath: node.relPath, error: e instanceof Error ? e.message : String(e) })
      }
    },
    [rootDir]
  )

  const renderNodes = (nodes: StartuoPanelTreeNode[], depth: number): ReactNode =>
    nodes.map((node) => {
      const isOpen = expanded.has(node.relPath)
      return (
        <div key={node.relPath}>
          <UnstyledButton
            data-testid={`startuo-panel-node-${node.relPath}`}
            onClick={() => (node.isDir ? toggleDir(node.relPath) : void openFile(node))}
            className="flex w-full items-center gap-1 rounded px-1.5 py-1 text-left text-xs transition-colors hover:bg-[var(--chatbox-background-tertiary)]"
            style={{ paddingLeft: 6 + depth * 14 }}
          >
            {node.isDir ? (
              isOpen ? (
                <IconChevronDown size={12} className="shrink-0 text-[var(--chatbox-tint-tertiary)]" />
              ) : (
                <IconChevronRight size={12} className="shrink-0 text-[var(--chatbox-tint-tertiary)]" />
              )
            ) : (
              <span className="w-3 shrink-0" />
            )}
            {node.isDir ? (
              isOpen ? (
                <IconFolderOpen size={14} className="shrink-0 text-amber-500" />
              ) : (
                <IconFolder size={14} className="shrink-0 text-amber-500" />
              )
            ) : (
              <IconFile size={14} className="shrink-0 text-[var(--chatbox-tint-tertiary)]" />
            )}
            <span className="min-w-0 flex-1 truncate">{node.name}</span>
            {!node.isDir && node.size != null && (
              <span className="shrink-0 text-[10px] text-[var(--chatbox-tint-tertiary)]">{formatBytes(node.size)}</span>
            )}
          </UnstyledButton>
          {node.isDir && isOpen && node.children && node.children.length > 0 && renderNodes(node.children, depth + 1)}
          {node.isDir && isOpen && (!node.children || node.children.length === 0) && (
            <Text size="10px" c="chatbox-tertiary" style={{ paddingLeft: 6 + (depth + 1) * 14 + 12 }}>
              （空文件夹）
            </Text>
          )}
        </div>
      )
    })

  return (
    <>
      <IconButton
        icon={IconBook}
        size="sm"
        aria-label="星拓面板"
        data-testid="startuo-panel-button"
        color="chatbox-secondary"
        onClick={() => setOpened(true)}
      />
      <Drawer
        opened={opened}
        onClose={() => setOpened(false)}
        position="right"
        size={420}
        title="星拓面板（只读）"
        padding="sm"
        overlayProps={{ backgroundOpacity: 0.35 }}
      >
        <Stack gap="xs" h="calc(100vh - 90px)">
          {workingDirectories.length === 0 ? (
            <Stack align="center" justify="center" gap="xs" className="flex-1 text-center">
              <Text size="sm" fw={600}>
                还没有授权工作目录
              </Text>
              <Text size="xs" c="chatbox-tertiary">
                在输入框下方「工作目录」按钮里授权一个文件夹（例如 D:\玲跃改造\星拓分身）。
                <br />
                授权后会自动创建四个子目录：项目目录 / 项目方案 / 执行进度 / 备份。
              </Text>
            </Stack>
          ) : (
            <>
              <Flex align="center" justify="space-between" gap="xs">
                <Text size="xs" c="chatbox-tertiary" className="min-w-0 flex-1 truncate" title={rootDir}>
                  {rootDir || ''}
                </Text>
                <Button
                  size="compact-xs"
                  variant="subtle"
                  leftSection={<IconRefresh size={13} />}
                  disabled={!rootDir || loading}
                  onClick={() => rootDir && void load(rootDir)}
                >
                  刷新
                </Button>
              </Flex>
              {workingDirectories.length > 1 && (
                <Flex gap={4} wrap="wrap">
                  {workingDirectories.map((dir) => (
                    <Button
                      key={dir}
                      size="compact-xs"
                      variant={dir === rootDir ? 'light' : 'subtle'}
                      onClick={() => setRootDir(dir)}
                    >
                      {dir.split(/[\\/]/).filter(Boolean).pop() || dir}
                    </Button>
                  ))}
                </Flex>
              )}
              <Text size="10px" c="chatbox-tertiary">
                只读浏览 · 写权限只在写手（工作模式工具）· 审稿/总结只读
              </Text>

              {preview ? (
                <Stack gap="xs" className="min-h-0 flex-1">
                  <Flex align="center" gap="xs">
                    <Button size="compact-xs" variant="subtle" onClick={() => setPreview(null)}>
                      ← 返回文件列表
                    </Button>
                    <Text size="xs" c="chatbox-tertiary" className="min-w-0 flex-1 truncate" title={preview.relPath}>
                      {preview.relPath}
                    </Text>
                  </Flex>
                  <ScrollArea className="min-h-0 flex-1" type="auto">
                    {preview.loading ? (
                      <Flex align="center" gap="xs" p="sm">
                        <Loader size="xs" />
                        <Text size="xs" c="chatbox-tertiary">
                          读取中…
                        </Text>
                      </Flex>
                    ) : preview.error ? (
                      <Text size="xs" c="chatbox-error">
                        {preview.error}
                      </Text>
                    ) : (
                      <>
                        <pre
                          className="m-0 whitespace-pre-wrap break-words rounded-md border border-solid border-[var(--chatbox-border-primary)] p-2 font-mono text-[11px] leading-relaxed text-[var(--chatbox-tint-primary)]"
                          data-testid="startuo-panel-preview"
                        >
                          {preview.text}
                        </pre>
                        {preview.truncated && (
                          <Text size="10px" c="chatbox-tertiary" mt={4}>
                            （文件较长，只预览了前 20 万字符）
                          </Text>
                        )}
                      </>
                    )}
                  </ScrollArea>
                </Stack>
              ) : (
                <ScrollArea className="min-h-0 flex-1" type="auto">
                  {loading ? (
                    <Flex align="center" gap="xs" p="sm">
                      <Loader size="xs" />
                      <Text size="xs" c="chatbox-tertiary">
                        读取文件树…
                      </Text>
                    </Flex>
                  ) : error ? (
                    <Text size="xs" c="chatbox-error">
                      {error}
                    </Text>
                  ) : tree.length === 0 ? (
                    <Text size="xs" c="chatbox-tertiary">
                      文件夹是空的（还没有文件）。
                    </Text>
                  ) : (
                    <>
                      {renderNodes(tree, 0)}
                      {truncated && (
                        <Text size="10px" c="chatbox-tertiary" mt={6}>
                          （文件太多，只显示了前一部分）
                        </Text>
                      )}
                    </>
                  )}
                </ScrollArea>
              )}
            </>
          )}
        </Stack>
      </Drawer>
    </>
  )
}
