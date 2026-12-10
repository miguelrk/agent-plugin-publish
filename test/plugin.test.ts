import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { extractEnvPlaceholders, loadPlugin, MCP_SCHEMA_URL, PLUGIN_SCHEMA_URL } from '../src'
import { ensureEnvGitignored, isEnvGitignored, parseEnvFile, upsertEnvFile } from '../src/utils'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'app-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('loadPlugin', () => {
  it('loads and validates a valid Agent Plugin 1.0 directory', () => {
    const dir = makeTempDir()
    writeFileSync(
      join(dir, 'plugin.json'),
      JSON.stringify({
        $schema: PLUGIN_SCHEMA_URL,
        name: 'netzo-erp',
        version: '1.2.0',
        description: 'Operational ERP tools and skills for AI agents',
        repository: 'https://github.com/netzo/app',
      }),
    )
    writeFileSync(
      join(dir, 'mcp.json'),
      JSON.stringify({
        $schema: MCP_SCHEMA_URL,
        mcpServers: {
          netzo: {
            type: 'streamable-http',
            url: 'https://app.netzo.io/mcp',
            headers: {
              'x-api-key': '${NETZO_API_KEY}',
            },
          },
        },
      }),
    )
    mkdirSync(join(dir, 'skills', 'orders'), { recursive: true })
    writeFileSync(
      join(dir, 'skills', 'orders', 'SKILL.md'),
      '---\nname: orders\ndescription: Manage orders\n---\n# Orders\n',
    )

    const plugin = loadPlugin(dir)
    expect(plugin.issues.filter((i) => i.level === 'error')).toEqual([])
    expect(plugin.manifest.name).toBe('netzo-erp')
    expect(plugin.skills).toHaveLength(1)
    expect(plugin.skills[0]?.name).toBe('orders')
    expect(plugin.envPlaceholders).toEqual(['NETZO_API_KEY'])
  })

  it('flags invalid plugin names and reserved MCP env keys', () => {
    const dir = makeTempDir()
    writeFileSync(
      join(dir, 'plugin.json'),
      JSON.stringify({
        $schema: PLUGIN_SCHEMA_URL,
        name: 'Invalid--Name',
      }),
    )
    writeFileSync(
      join(dir, 'mcp.json'),
      JSON.stringify({
        $schema: MCP_SCHEMA_URL,
        mcpServers: {
          bad: {
            type: 'stdio',
            command: 'node',
            env: { PLUGIN_ROOT: '/tmp' },
          },
        },
      }),
    )

    const plugin = loadPlugin(dir)
    const errors = plugin.issues.filter((i) => i.level === 'error')
    expect(errors.length).toBeGreaterThanOrEqual(2)
    expect(errors.some((e) => e.file === 'plugin.json')).toBe(true)
    expect(errors.some((e) => e.file === 'mcp.json')).toBe(true)
  })

  it('ignores PLUGIN_ROOT and PLUGIN_DATA when extracting env placeholders', () => {
    const vars = extractEnvPlaceholders({
      $schema: MCP_SCHEMA_URL,
      mcpServers: {
        srv: {
          type: 'stdio',
          command: '${PLUGIN_ROOT}/bin/server',
          env: {
            TOKEN: '${MY_SECRET_TOKEN}',
            DATA: '${PLUGIN_DATA}/db',
          },
        },
      },
    })
    expect(vars).toEqual(['MY_SECRET_TOKEN'])
  })
})

describe('secure env & gitignore helpers', () => {
  it('upserts .env with 0600 permissions and preserves comments', () => {
    const dir = makeTempDir()
    const envPath = join(dir, '.env')
    writeFileSync(envPath, '# local secrets\nEXISTING=1\n')

    upsertEnvFile(envPath, { EXISTING: '2', NEW_SECRET: 's3cr3t value' })

    const parsed = parseEnvFile(envPath)
    expect(parsed).toEqual({ EXISTING: '2', NEW_SECRET: 's3cr3t value' })
    expect(readFileSync(envPath, 'utf8')).toContain('# local secrets')

    if (process.platform !== 'win32') {
      const mode = statSync(envPath).mode & 0o777
      expect(mode).toBe(0o600)
    }
  })

  it('detects and adds .env to .gitignore', () => {
    const dir = makeTempDir()
    expect(isEnvGitignored(dir)).toBe(false)
    ensureEnvGitignored(dir)
    expect(isEnvGitignored(dir)).toBe(true)
  })
})
