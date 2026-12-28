/** Model catalog for the management panel, rebuilt on the DSH 0.4 LLM registry. */
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'

export interface ModelCatalogModel {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly reasoning?: { readonly efforts: readonly { readonly id: string; readonly name: string; readonly description?: string }[] }
}

export interface ModelProviderGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly ModelCatalogModel[]
}

export interface ModelCatalogFailure {
  readonly id: string
  readonly name: string
  readonly message: string
}

/** Host model catalog and the default selection used by unconfigured Sessions. */
export interface ModelCatalog {
  readonly default: ModelSelection | null
  /** Provider routes with at least one currently available catalog model. */
  readonly routableProviders: readonly string[]
  readonly groups: readonly ModelProviderGroup[]
  readonly failures: readonly ModelCatalogFailure[]
}

interface DefaultModelService {
  currentSelection(): ModelSelection
}

/** Read the default selection from the optional DSH default-model service. */
function defaultSelection(ctx: Context): ModelSelection | null {
  try {
    const service = ctx.get('agentDefaultModel') as DefaultModelService | undefined
    return service?.currentSelection() ?? null
  } catch {
    return null
  }
}

/** Build the same catalog shape the management panel used before DSH 0.4 removed SessionController.modelCatalog(). */
export async function modelCatalog(ctx: Context): Promise<ModelCatalog> {
  const groups: ModelProviderGroup[] = []
  const failures: ModelCatalogFailure[] = []
  for (const provider of ctx.llm.listProviders()) {
    try {
      const models = await ctx.llm.listModels(provider.id)
      const resolved: ModelCatalogModel[] = []
      for (const model of models) {
        let reasoning: ModelCatalogModel['reasoning']
        try {
          const info = await ctx.llm.resolveModelInfo(provider.id, model.id)
          if (info.reasoning) reasoning = info.reasoning
        } catch {
          // A model may be listed without exact metadata; the selector still accepts its id.
        }
        resolved.push({
          id: model.id,
          name: model.name,
          ...(model.description ? { description: model.description } : {}),
          ...(reasoning ? { reasoning } : {}),
        })
      }
      if (resolved.length > 0) groups.push({ id: provider.id, name: provider.name, models: resolved })
    } catch (error) {
      failures.push({ id: provider.id, name: provider.name, message: error instanceof Error ? error.message : String(error) })
    }
  }
  return {
    default: defaultSelection(ctx),
    routableProviders: groups.map(group => group.id),
    groups,
    failures,
  }
}
