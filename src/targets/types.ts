import type { LoadedPlugin } from '../plugin'
import type { TargetId } from '../schema'

export type PublishMode = 'automated' | 'pr' | 'git' | 'portal'

export interface TargetEnvRequirement {
  name: string
  description: string
  secret: boolean
  required?: boolean
}

export interface TargetBinRequirement {
  name: string
  installHint: string
  optional?: boolean
}

export interface TargetRequirements {
  env?: TargetEnvRequirement[]
  bins?: TargetBinRequirement[]
  githubPermissions?: string[]
}

export interface PackResult {
  target: TargetId
  outDir: string
  files: string[]
  archivePath?: string
  warnings: string[]
}

export interface PublishOptions {
  dryRun?: boolean
  ci?: boolean
  openPr?: boolean
  sync?: boolean
}

export interface PublishResult {
  target: TargetId
  status: 'published' | 'packed' | 'dry-run' | 'skipped' | 'failed'
  message: string
  nextSteps: string[]
}

export interface TargetAdapter {
  id: TargetId
  name: string
  hint: string
  mode: PublishMode
  portalUrl?: string
  requirements: TargetRequirements
  pack: (plugin: LoadedPlugin, outDir: string) => PackResult
  sync?: (plugin: LoadedPlugin, packResult: PackResult) => string[]
  publish: (plugin: LoadedPlugin, packResult: PackResult, options: PublishOptions) => PublishResult
}
