import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import {
  MCP_REGISTRY_SCHEMA_URL,
  MCP_SCHEMA_URL,
  packTargets,
  PLUGIN_SCHEMA_URL,
  PUBLISHER_EXTENSION_KEY,
  publishTargets,
  TARGET_IDS,
} from '../src'

const tempDirs: string[] = []

function createFixturePlugin(): string {
  const dir = mkdtempSync(join(tmpdir(), 'app-targets-'))
  tempDirs.push(dir)

  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify({
      $schema: PLUGIN_SCHEMA_URL,
      name: 'demo-plugin',
      version: '1.0.0',
      description: 'Demo Agent Plugin for multi-marketplace packing',
      author: { name: 'Miguel Romera', email: 'miguel@netzo.io' },
      repository: 'https://github.com/miguelrk/demo-plugin',
      homepage: 'https://example.com',
      license: 'MIT',
      extensions: {
        [PUBLISHER_EXTENSION_KEY]: {
          mcpRegistry: {
            title: 'Demo Plugin',
            identifier: '@miguelrk/demo-plugin',
          },
          grok: {
            category: 'productivity',
          },
        },
      },
    }),
  )

  writeFileSync(
    join(dir, 'mcp.json'),
    JSON.stringify({
      $schema: MCP_SCHEMA_URL,
      mcpServers: {
        demo: {
          type: 'streamable-http',
          url: 'https://api.example.com/mcp',
          headers: {
            'x-api-key': '${DEMO_API_KEY}',
          },
        },
      },
    }),
  )

  mkdirSync(join(dir, 'skills', 'hello'), { recursive: true })
  writeFileSync(
    join(dir, 'skills', 'hello', 'SKILL.md'),
    '---\nname: hello\ndescription: Say hello\n---\n# Hello\n',
  )

  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('target packing & dry-run publishing', () => {
  it('packs valid artifacts for all 6 marketplaces', () => {
    const dir = createFixturePlugin()
    const outDir = join(dir, 'dist', 'publish')
    const results = packTargets(dir, { outDir })

    expect(results.map((r) => r.target)).toEqual([...TARGET_IDS])

    // 1. MCP Registry
    const serverJson = JSON.parse(readFileSync(join(outDir, 'mcp-registry', 'server.json'), 'utf8'))
    expect(serverJson.$schema).toBe(MCP_REGISTRY_SCHEMA_URL)
    expect(serverJson.name).toBe('io.github.miguelrk/demo-plugin')
    expect(serverJson.remotes[0]).toMatchObject({
      type: 'streamable-http',
      url: 'https://api.example.com/mcp',
      headers: [{ name: 'x-api-key', isRequired: true, isSecret: true }],
    })
    expect(serverJson.packages[0]).toMatchObject({
      registryType: 'npm',
      identifier: '@miguelrk/demo-plugin',
      version: '1.0.0',
    })

    // 2. Claude
    const claudePlugin = JSON.parse(
      readFileSync(join(outDir, 'claude', '.claude-plugin', 'plugin.json'), 'utf8'),
    )
    const claudeMarket = JSON.parse(
      readFileSync(join(outDir, 'claude', '.claude-plugin', 'marketplace.json'), 'utf8'),
    )
    expect(claudePlugin.name).toBe('demo-plugin')
    expect(claudeMarket.plugins[0].name).toBe('demo-plugin')
    expect(existsSync(join(outDir, 'claude', 'skills', 'hello', 'SKILL.md'))).toBe(true)

    // 3. Cursor
    const cursorPlugin = JSON.parse(
      readFileSync(join(outDir, 'cursor', '.cursor-plugin', 'plugin.json'), 'utf8'),
    )
    expect(cursorPlugin.name).toBe('demo-plugin')
    expect(existsSync(join(outDir, 'cursor', 'mcp.json'))).toBe(true)

    // 4. OpenAI (+ readable ZIP archive with com.openai.auth)
    const zipPath = join(outDir, 'openai', 'demo-plugin-1.0.0.zip')
    expect(existsSync(zipPath)).toBe(true)
    const unzipped = unzipSync(new Uint8Array(readFileSync(zipPath)))
    const entries = Object.keys(unzipped)
    expect(entries).toContain('plugin.json')
    expect(entries).toContain('.codex-plugin/plugin.json')
    expect(entries).toContain('marketplace.json')
    expect(entries).toContain('skills/hello/SKILL.md')
    const openaiMcp = JSON.parse(new TextDecoder().decode(unzipped['mcp.json']))
    expect(openaiMcp.mcpServers.demo.extensions['com.openai'].auth).toEqual({
      type: 'oauth',
      client: { mode: 'dcr' },
    })

    // 5. GitHub Copilot
    const ghMarket = JSON.parse(
      readFileSync(join(outDir, 'github', '.github', 'plugin', 'marketplace.json'), 'utf8'),
    )
    expect(ghMarket.plugins[0].source).toBe('./plugins/demo-plugin')
    expect(existsSync(join(outDir, 'github', 'plugins', 'demo-plugin', 'plugin.json'))).toBe(true)

    // 6. Grok
    const grokEntry = JSON.parse(
      readFileSync(join(outDir, 'grok', 'marketplace-entry.json'), 'utf8'),
    )
    expect(grokEntry.category).toBe('productivity')
    expect(grokEntry.source.repo).toBe('miguelrk/demo-plugin')
  })

  it('runs dry-run publish across all targets without external side effects', () => {
    const dir = createFixturePlugin()
    const results = publishTargets(dir, { dryRun: true, ci: true })
    expect(results).toHaveLength(TARGET_IDS.length)
    expect(results.every((r) => r.status === 'dry-run')).toBe(true)
  })

  it('syncs Claude, Cursor, and GitHub marketplace manifests into plugin root', () => {
    const dir = createFixturePlugin()
    packTargets(dir, { targets: ['claude', 'cursor', 'github'], sync: true })

    expect(existsSync(join(dir, '.claude-plugin', 'plugin.json'))).toBe(true)
    expect(existsSync(join(dir, '.claude-plugin', 'marketplace.json'))).toBe(true)
    expect(existsSync(join(dir, '.cursor-plugin', 'plugin.json'))).toBe(true)

    const ghMarket = JSON.parse(
      readFileSync(join(dir, '.github', 'plugin', 'marketplace.json'), 'utf8'),
    )
    expect(ghMarket.plugins[0].source).toBe('./')
  })
})
