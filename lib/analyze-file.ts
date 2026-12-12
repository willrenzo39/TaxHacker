import { analyzeTransaction, AnalysisResult } from "@/ai/analyze"
import { AnalyzeAttachment, loadAttachmentsForAI } from "@/ai/attachments"
import { buildLLMPrompt } from "@/ai/prompt"
import { fieldsToJsonSchema } from "@/ai/schema"
import { isAiBalanceExhausted, isSubscriptionExpired } from "@/lib/auth"
import { getCategories } from "@/models/categories"
import { DEFAULT_PROMPT_ANALYSE_NEW_FILE } from "@/models/defaults"
import { getFields } from "@/models/fields"
import { getProjects } from "@/models/projects"
import { getSettings } from "@/models/settings"
import { updateUser } from "@/models/users"
import { File, User } from "@/prisma/client"

// Reads one unsorted file with the AI and stores the result on the file (cachedParseResult).
// Shared by the browser route and by code that runs with no browser (email sync).

export type AnalyzeFileFailure = "ai_balance_exhausted" | "subscription_expired" | "attachments_failed" | "analysis_failed"

export type AnalyzeFileOutcome =
  | { ok: true; data: AnalysisResult }
  | { ok: false; reason: AnalyzeFileFailure; error: string; rateLimited: boolean }

export type AnalyzeFileDeps = {
  loadAttachments: (user: User, file: File) => Promise<AnalyzeAttachment[]>
  getSettings: typeof getSettings
  getFields: typeof getFields
  getCategories: typeof getCategories
  getProjects: typeof getProjects
  analyze: typeof analyzeTransaction
  chargeScan: (userId: string) => Promise<unknown>
}

const defaultDeps: AnalyzeFileDeps = {
  loadAttachments: loadAttachmentsForAI,
  getSettings,
  getFields,
  getCategories,
  getProjects,
  analyze: analyzeTransaction,
  chargeScan: (userId) => updateUser(userId, { aiBalance: { decrement: 1 } }),
}

export async function analyzeFile(
  user: User,
  file: File,
  deps: AnalyzeFileDeps = defaultDeps
): Promise<AnalyzeFileOutcome> {
  if (isAiBalanceExhausted(user)) {
    return {
      ok: false,
      reason: "ai_balance_exhausted",
      error: "You used all of your pre-paid AI scans, please upgrade your account or buy new subscription plan",
      rateLimited: false,
    }
  }

  if (isSubscriptionExpired(user)) {
    return {
      ok: false,
      reason: "subscription_expired",
      error: "Your subscription has expired, please upgrade your account or buy new subscription plan",
      rateLimited: false,
    }
  }

  let attachments: AnalyzeAttachment[]
  try {
    attachments = await deps.loadAttachments(user, file)
  } catch (error) {
    console.error("Failed to retrieve files:", error)
    return { ok: false, reason: "attachments_failed", error: "Failed to retrieve files: " + error, rateLimited: false }
  }

  const settings = await deps.getSettings(user.id)
  const fields = await deps.getFields(user.id)
  const categories = await deps.getCategories(user.id)
  const projects = await deps.getProjects(user.id)

  const prompt = buildLLMPrompt(
    settings.prompt_analyse_new_file || DEFAULT_PROMPT_ANALYSE_NEW_FILE,
    fields,
    categories,
    projects
  )
  const schema = fieldsToJsonSchema(fields)

  const results = await deps.analyze(prompt, schema, attachments, file.id, user.id)

  if (results.data?.tokensUsed && results.data.tokensUsed > 0) {
    await deps.chargeScan(user.id)
  }

  if (!results.success || !results.data) {
    const error = results.error || "Failed to analyze invoice"
    return { ok: false, reason: "analysis_failed", error, rateLimited: /\(HTTP 429\)/.test(error) }
  }

  return { ok: true, data: results.data }
}
