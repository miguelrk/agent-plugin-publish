import type { TargetId } from '../schema'
import type { TargetAdapter } from './types'
import { TARGET_IDS } from '../schema'
import { claudeTarget } from './claude'
import { cursorTarget } from './cursor'
import { githubTarget } from './github'
import { grokTarget } from './grok'
import { mcpRegistryTarget } from './mcp-registry'
import { openaiTarget } from './openai'

export const TARGETS: Record<TargetId, TargetAdapter> = {
  'mcp-registry': mcpRegistryTarget,
  claude: claudeTarget,
  cursor: cursorTarget,
  openai: openaiTarget,
  github: githubTarget,
  grok: grokTarget,
}

export const TARGET_LIST: TargetAdapter[] = TARGET_IDS.map((id) => TARGETS[id])

export function parseTargetList(raw?: string): TargetId[] {
  if (!raw) return [...TARGET_IDS]
  const items = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const invalid = items.filter((i) => !TARGET_IDS.includes(i as TargetId))
  if (invalid.length > 0) {
    throw new Error(
      `Unknown target(s): ${invalid.join(', ')}. Valid targets: ${TARGET_IDS.join(', ')}`,
    )
  }
  return [...new Set(items as TargetId[])]
}

export type {
  PackResult,
  PublishMode,
  PublishOptions,
  PublishResult,
  TargetAdapter,
  TargetRequirements,
} from './types'
