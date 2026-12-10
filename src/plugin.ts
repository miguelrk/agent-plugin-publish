import type { McpConfig, PluginManifest, PublisherExtension } from './schema'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  McpConfigSchema,
  PluginManifestSchema,
  PUBLISHER_EXTENSION_KEY,
  PublisherExtensionSchema,
} from './schema'
import { parseGitHubRepo, readJsonFile, runBin } from './utils'

export interface SkillInfo {
  name: string
  description?: string
  dir: string
}

export interface GitInfo {
  remoteUrl?: string
  github?: { owner: string; repo: string; httpsUrl: string }
  commitSha?: string
}

export interface ValidationIssue {
  level: 'error' | 'warning'
  file: string
  message: string
}

export interface LoadedPlugin {
  dir: string
  manifest: PluginManifest
  mcp?: McpConfig
  skills: SkillInfo[]
  extension: PublisherExtension
  git: GitInfo
  envPlaceholders: string[]
  issues: ValidationIssue[]
}

const ENV_PLACEHOLDER_RE = /\$\{([A-Z_][A-Z0-9_]*)\}/g
const RESERVED_PLACEHOLDERS = new Set(['PLUGIN_ROOT', 'PLUGIN_DATA'])
const SHA40_RE = /^[0-9a-f]{40}$/i
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---/
const LINE_SPLIT_RE = /\r?\n/
const FRONTMATTER_KV_RE = /^(name|description):[ \t]*(\S.*)$/
const SURROUNDING_QUOTES_RE = /^["']|["']$/g

export function readGitInfo(dir: string): GitInfo {
  const remote = runBin('git', ['remote', 'get-url', 'origin'], { cwd: dir })
  const sha = runBin('git', ['rev-parse', 'HEAD'], { cwd: dir })
  const remoteUrl = remote.ok && remote.stdout ? remote.stdout : undefined
  return {
    remoteUrl,
    github: parseGitHubRepo(remoteUrl),
    commitSha: sha.ok && SHA40_RE.test(sha.stdout) ? sha.stdout : undefined,
  }
}

export function extractEnvPlaceholders(mcp?: McpConfig): string[] {
  if (!mcp) return []
  const found = new Set<string>()
  const scan = (value: string): void => {
    for (const match of value.matchAll(ENV_PLACEHOLDER_RE)) {
      const name = match[1]
      if (name && !RESERVED_PLACEHOLDERS.has(name)) found.add(name)
    }
  }

  for (const server of Object.values(mcp.mcpServers)) {
    if (server.type === 'stdio') {
      scan(server.command)
      for (const arg of server.args ?? []) scan(arg)
      for (const val of Object.values(server.env ?? {})) scan(val)
    } else {
      scan(server.url)
      for (const val of Object.values(server.headers ?? {})) scan(val)
    }
  }

  return [...found].sort()
}

function parseSkillFrontmatter(content: string): { name?: string; description?: string } {
  const match = content.match(FRONTMATTER_RE)
  if (!match?.[1]) return {}
  const result: { name?: string; description?: string } = {}
  for (const line of match[1].split(LINE_SPLIT_RE)) {
    const kv = line.match(FRONTMATTER_KV_RE)
    if (!kv?.[1] || !kv[2]) continue
    const value = kv[2].trim().replace(SURROUNDING_QUOTES_RE, '')
    if (kv[1] === 'name') result.name = value
    if (kv[1] === 'description') result.description = value
  }
  return result
}

export function loadPlugin(pluginDir = '.'): LoadedPlugin {
  const dir = resolve(pluginDir)
  const issues: ValidationIssue[] = []
  const manifestPath = join(dir, 'plugin.json')

  if (!existsSync(manifestPath)) {
    throw new Error(
      `Missing plugin.json in ${dir}. Run "agent-plugin-publish setup" to initialize one.`,
    )
  }

  let rawManifest: unknown
  try {
    rawManifest = readJsonFile(manifestPath)
  } catch (err) {
    throw new Error(`Invalid JSON in plugin.json: ${(err as Error).message}`)
  }

  const parsedManifest = PluginManifestSchema.safeParse(rawManifest)
  if (!parsedManifest.success) {
    for (const issue of parsedManifest.error.issues) {
      issues.push({
        level: 'error',
        file: 'plugin.json',
        message: `${issue.path.join('.') || '<root>'}: ${issue.message}`,
      })
    }
  }

  const manifest = parsedManifest.success ? parsedManifest.data : (rawManifest as PluginManifest)

  // Parse optional publisher extension inside plugin.json
  let extension: PublisherExtension = {}
  const rawExt = manifest.extensions?.[PUBLISHER_EXTENSION_KEY]
  if (rawExt !== undefined) {
    const parsedExt = PublisherExtensionSchema.safeParse(rawExt)
    if (parsedExt.success) {
      extension = parsedExt.data
    } else {
      for (const issue of parsedExt.error.issues) {
        issues.push({
          level: 'error',
          file: 'plugin.json',
          message: `extensions.${PUBLISHER_EXTENSION_KEY}.${issue.path.join('.')}: ${issue.message}`,
        })
      }
    }
  }

  // Parse optional mcp.json
  let mcp: McpConfig | undefined
  const mcpPath = join(dir, 'mcp.json')
  if (existsSync(mcpPath)) {
    try {
      const rawMcp = readJsonFile(mcpPath)
      const parsedMcp = McpConfigSchema.safeParse(rawMcp)
      if (parsedMcp.success) {
        mcp = parsedMcp.data
        for (const [id, srv] of Object.entries(mcp.mcpServers)) {
          if (srv.type === 'sse') {
            issues.push({
              level: 'warning',
              file: 'mcp.json',
              message: `mcpServers.${id} uses legacy "sse" transport; prefer "streamable-http".`,
            })
          }
        }
      } else {
        for (const issue of parsedMcp.error.issues) {
          issues.push({
            level: 'error',
            file: 'mcp.json',
            message: `${issue.path.join('.') || '<root>'}: ${issue.message}`,
          })
        }
      }
    } catch (err) {
      issues.push({
        level: 'error',
        file: 'mcp.json',
        message: `Invalid JSON: ${(err as Error).message}`,
      })
    }
  }

  // Discover and validate skills/
  const skills: SkillInfo[] = []
  const skillsDir = join(dir, 'skills')
  if (existsSync(skillsDir) && statSync(skillsDir).isDirectory()) {
    for (const entry of readdirSync(skillsDir).sort()) {
      const skillPath = join(skillsDir, entry)
      if (!statSync(skillPath).isDirectory()) continue
      const skillFile = join(skillPath, 'SKILL.md')
      if (!existsSync(skillFile)) {
        issues.push({
          level: 'error',
          file: `skills/${entry}`,
          message: 'Missing required SKILL.md file.',
        })
        continue
      }
      const fm = parseSkillFrontmatter(readFileSync(skillFile, 'utf8'))
      if (!fm.name || !fm.description) {
        issues.push({
          level: 'warning',
          file: `skills/${entry}/SKILL.md`,
          message: 'Frontmatter should define both "name" and "description".',
        })
      }
      skills.push({
        name: fm.name || entry,
        description: fm.description,
        dir: skillPath,
      })
    }
  }

  // Useful cross-marketplace warnings
  if (!manifest.version) {
    issues.push({
      level: 'warning',
      file: 'plugin.json',
      message:
        'Missing "version" (required by MCP Registry, Claude, Cursor, and OpenAI; defaults to 0.1.0 when packing).',
    })
  }
  if (!manifest.description) {
    issues.push({
      level: 'warning',
      file: 'plugin.json',
      message: 'Missing "description" (required by most marketplaces).',
    })
  }
  if (!mcp && skills.length === 0) {
    issues.push({
      level: 'warning',
      file: 'plugin.json',
      message: 'Plugin has neither mcp.json nor skills/ directory.',
    })
  }

  const git = readGitInfo(dir)
  // Prefer plugin.json repository field if present
  if (manifest.repository && !git.github) git.github = parseGitHubRepo(manifest.repository)

  return {
    dir,
    manifest,
    mcp,
    skills,
    extension,
    git,
    envPlaceholders: extractEnvPlaceholders(mcp),
    issues,
  }
}

export function resolveRepoInfo(
  plugin: LoadedPlugin,
): { owner: string; repo: string; httpsUrl: string } | undefined {
  return parseGitHubRepo(plugin.manifest.repository) ?? plugin.git.github
}

export function resolveVersion(plugin: LoadedPlugin): string {
  return plugin.manifest.version || '0.1.0'
}
