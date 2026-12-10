import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { zipSync } from 'fflate'

export interface CommandResult {
  ok: boolean
  code: number
  stdout: string
  stderr: string
}

/**
 * Run an external binary safely without shell interpolation.
 */
export function runBin(
  bin: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string } = {},
): CommandResult {
  const res = spawnSync(bin, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    input: options.input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  })

  if (res.error) {
    return {
      ok: false,
      code: 127,
      stdout: '',
      stderr: res.error.message,
    }
  }

  return {
    ok: res.status === 0,
    code: res.status ?? 1,
    stdout: (res.stdout ?? '').trim(),
    stderr: (res.stderr ?? '').trim(),
  }
}

export function hasBin(bin: string): boolean {
  const probe = process.platform === 'win32' ? 'where' : 'which'
  return runBin(probe, [bin]).ok
}

export function readJsonFile(filePath: string): unknown {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

export function writeJsonFile(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

export function resetDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

export function copyDirIfExists(src: string, dest: string): boolean {
  if (!existsSync(src)) return false
  mkdirSync(dirname(dest), { recursive: true })
  cpSync(src, dest, { recursive: true })
  return true
}

/**
 * Create a portable .zip archive from a directory using fflate (no external zip binary required).
 */
export function createZipFromDir(sourceDir: string, outZipPath: string): void {
  const files: Record<string, Uint8Array> = {}

  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const fullPath = join(dir, entry)
      const stat = statSync(fullPath)
      if (stat.isDirectory()) {
        walk(fullPath)
      } else {
        const relPath = relative(sourceDir, fullPath).split('\\').join('/')
        files[relPath] = new Uint8Array(readFileSync(fullPath))
      }
    }
  }

  walk(sourceDir)
  mkdirSync(dirname(outZipPath), { recursive: true })
  writeFileSync(outZipPath, zipSync(files, { level: 6 }))
}

const LINE_SPLIT_RE = /\r?\n/
const ENV_NEEDS_QUOTES_RE = /[\s"'#]/
const GIT_PLUS_PREFIX_RE = /^git\+/
const DOT_GIT_SUFFIX_RE = /\.git$/
const GITHUB_REPO_RE = /github\.com[:/]([^/\s]+)\/([^/\s#?]+)/i

/**
 * Parse a .env file into a key-value map.
 */
export function parseEnvFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) return {}
  const result: Record<string, string> = {}
  const lines = readFileSync(filePath, 'utf8').split(LINE_SPLIT_RE)
  for (const raw of lines) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const idx = line.indexOf('=')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    let val = line.slice(idx + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
      val = val.slice(1, -1)
    result[key] = val
  }
  return result
}

/**
 * Update keys in a local .env file with restrictive 0o600 permissions.
 */
export function upsertEnvFile(filePath: string, updates: Record<string, string>): void {
  const existing = existsSync(filePath) ? readFileSync(filePath, 'utf8').split(LINE_SPLIT_RE) : []
  const remaining = new Map(Object.entries(updates))
  const nextLines: string[] = []

  for (const line of existing) {
    const trimmed = line.trim()
    const eqIdx = trimmed.indexOf('=')
    if (trimmed && !trimmed.startsWith('#') && eqIdx > 0) {
      const key = trimmed.slice(0, eqIdx).trim()
      if (remaining.has(key)) {
        nextLines.push(`${key}=${formatEnvValue(remaining.get(key)!)}`)
        remaining.delete(key)
        continue
      }
    }
    nextLines.push(line)
  }

  // Drop trailing blank lines before appending new keys
  while (nextLines.length > 0 && nextLines.at(-1) === '') nextLines.pop()

  for (const [key, val] of remaining) nextLines.push(`${key}=${formatEnvValue(val)}`)

  writeFileSync(filePath, `${nextLines.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    chmodSync(filePath, 0o600)
  } catch {
    // Best effort on platforms that ignore POSIX mode bits
  }
}

function formatEnvValue(value: string): string {
  if (ENV_NEEDS_QUOTES_RE.test(value)) return JSON.stringify(value)
  return value
}

/**
 * Check whether .env is matched in .gitignore.
 */
export function isEnvGitignored(rootDir: string): boolean {
  const gitignorePath = resolve(rootDir, '.gitignore')
  if (!existsSync(gitignorePath)) return false
  const lines = readFileSync(gitignorePath, 'utf8')
    .split(LINE_SPLIT_RE)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
  return lines.some((l) => l === '.env' || l === '/.env' || l === '.env*' || l === '*.env')
}

export function ensureEnvGitignored(rootDir: string): void {
  if (isEnvGitignored(rootDir)) return
  const gitignorePath = resolve(rootDir, '.gitignore')
  const existing = existsSync(gitignorePath) ? readFileSync(gitignorePath, 'utf8') : ''
  const prefix = existing && !existing.endsWith('\n') ? '\n' : ''
  writeFileSync(gitignorePath, `${existing}${prefix}.env\n.env.local\n`, 'utf8')
}

export function parseGitHubRepo(
  url?: string,
): { owner: string; repo: string; httpsUrl: string } | undefined {
  if (!url) return undefined
  const normalized = url.replace(GIT_PLUS_PREFIX_RE, '').replace(DOT_GIT_SUFFIX_RE, '').trim()
  const match = normalized.match(GITHUB_REPO_RE)
  if (!match?.[1] || !match[2]) return undefined
  return {
    owner: match[1],
    repo: match[2],
    httpsUrl: `https://github.com/${match[1]}/${match[2]}`,
  }
}
