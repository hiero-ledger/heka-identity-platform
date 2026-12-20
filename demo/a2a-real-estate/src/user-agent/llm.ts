/**
 * The language model behind the user's agent: OpenAI through Genkit's compat-oai plugin. Optional;
 * without a key the agent reads the task with its rules and speaks in templates, and the trust model
 * never depends on a model.
 *
 * `Llm` hides Genkit behind one call, so the narrator is unit-testable with a scripted model and
 * Genkit (ESM) is imported dynamically from this CommonJS process only when a key is configured.
 */

export interface LlmConfig {
  apiKey: string
  model: string
  baseUrl?: string
}

/** `undefined` without a usable key; the `.env.example` placeholder does not count. */
export function llmConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LlmConfig | undefined {
  const apiKey = env.OPENAI_API_KEY
  if (!apiKey || apiKey.startsWith('your_')) return undefined
  return { apiKey, model: env.OPENAI_MODEL || 'gpt-4o-mini', baseUrl: env.OPENAI_BASE_URL || undefined }
}

export interface Llm {
  /** A plain text completion: the model's answer to one prompt under a system instruction. */
  complete(input: { system: string; prompt: string; signal?: AbortSignal }): Promise<string>
}

export async function createLlm(config: LlmConfig): Promise<Llm> {
  const { genkit } = await import('genkit')
  const { openAI } = await import('@genkit-ai/compat-oai/openai')

  // OPENAI_BASE_URL is honoured by the OpenAI SDK itself; the plugin takes only the key.
  const ai = genkit({ plugins: [openAI({ apiKey: config.apiKey })], model: openAI.model(config.model) })

  return {
    async complete({ system, prompt, signal }) {
      const response = await ai.generate({ system, prompt, abortSignal: signal })
      return response.text
    },
  }
}
