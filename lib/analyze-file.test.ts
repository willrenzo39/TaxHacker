import { beforeEach, describe, expect, it, vi } from "vitest"

// Import-time mocks so loading ./analyze-file doesn't parse config or open a database.
vi.mock("@/ai/analyze", () => ({ analyzeTransaction: vi.fn() }))
vi.mock("@/ai/attachments", () => ({ loadAttachmentsForAI: vi.fn() }))
vi.mock("@/models/settings", () => ({ getSettings: vi.fn() }))
vi.mock("@/models/fields", () => ({ getFields: vi.fn() }))
vi.mock("@/models/categories", () => ({ getCategories: vi.fn() }))
vi.mock("@/models/projects", () => ({ getProjects: vi.fn() }))
vi.mock("@/models/users", () => ({ updateUser: vi.fn() }))
vi.mock("@/lib/auth", () => ({ isAiBalanceExhausted: vi.fn(() => false), isSubscriptionExpired: vi.fn(() => false) }))

const { analyzeFile } = await import("./analyze-file")
import { isAiBalanceExhausted, isSubscriptionExpired } from "@/lib/auth"
import { Field, File, User } from "@/prisma/client"
import type { AnalyzeFileDeps } from "./analyze-file"

const user = { id: "user-1" } as unknown as User
const file = { id: "file-1", filename: "receipt.pdf" } as unknown as File
const totalField = { code: "total", type: "number", llm_prompt: "total amount" } as unknown as Field

function fakeDeps(overrides: Partial<AnalyzeFileDeps> = {}): AnalyzeFileDeps {
  return {
    loadAttachments: vi.fn(async () => [{ filename: "receipt.webp", contentType: "image/webp", base64: "AAA" }]),
    getSettings: vi.fn(async () => ({ prompt_analyse_new_file: "Fields:\n{fields}" })) as unknown as AnalyzeFileDeps["getSettings"],
    getFields: vi.fn(async () => [totalField]) as unknown as AnalyzeFileDeps["getFields"],
    getCategories: vi.fn(async () => []) as unknown as AnalyzeFileDeps["getCategories"],
    getProjects: vi.fn(async () => []) as unknown as AnalyzeFileDeps["getProjects"],
    // Fake LLM: answers with a fixed reading and token count.
    analyze: vi.fn(async () => ({ success: true, data: { output: { total: "12.50" }, tokensUsed: 321 } })),
    chargeScan: vi.fn(async () => undefined),
    ...overrides,
  }
}

beforeEach(() => {
  vi.mocked(isAiBalanceExhausted).mockReturnValue(false)
  vi.mocked(isSubscriptionExpired).mockReturnValue(false)
})

describe("analyzeFile", () => {
  it("reads the file with the user's prompt and fields, and charges one scan", async () => {
    const deps = fakeDeps()
    const outcome = await analyzeFile(user, file, deps)

    expect(outcome).toEqual({ ok: true, data: { output: { total: "12.50" }, tokensUsed: 321 } })
    const [prompt, schema, attachments, fileId, userId] = vi.mocked(deps.analyze).mock.calls[0]
    expect(prompt).toContain("- total: total amount")
    expect((schema as { properties: Record<string, unknown> }).properties).toHaveProperty("total")
    expect(attachments).toHaveLength(1)
    expect([fileId, userId]).toEqual(["file-1", "user-1"])
    expect(deps.chargeScan).toHaveBeenCalledWith("user-1")
  })

  it("does not charge when no tokens were used", async () => {
    const deps = fakeDeps({ analyze: vi.fn(async () => ({ success: true, data: { output: {}, tokensUsed: 0 } })) })
    await analyzeFile(user, file, deps)
    expect(deps.chargeScan).not.toHaveBeenCalled()
  })

  it("stops before the AI when the scan balance is used up", async () => {
    vi.mocked(isAiBalanceExhausted).mockReturnValue(true)
    const deps = fakeDeps()
    const outcome = await analyzeFile(user, file, deps)
    expect(outcome).toMatchObject({ ok: false, reason: "ai_balance_exhausted" })
    expect(deps.analyze).not.toHaveBeenCalled()
  })

  it("stops before the AI when the subscription has expired", async () => {
    vi.mocked(isSubscriptionExpired).mockReturnValue(true)
    const deps = fakeDeps()
    const outcome = await analyzeFile(user, file, deps)
    expect(outcome).toMatchObject({ ok: false, reason: "subscription_expired" })
    expect(deps.analyze).not.toHaveBeenCalled()
  })

  it("reports a file that can't be loaded", async () => {
    const deps = fakeDeps({ loadAttachments: vi.fn(async () => { throw new Error("missing on disk") }) })
    const outcome = await analyzeFile(user, file, deps)
    expect(outcome).toMatchObject({ ok: false, reason: "attachments_failed" })
    expect(outcome.ok === false && outcome.error).toContain("missing on disk")
    expect(deps.analyze).not.toHaveBeenCalled()
  })

  it("flags a rate-limited AI failure", async () => {
    const deps = fakeDeps({ analyze: vi.fn(async () => ({ success: false, error: "Too many requests (HTTP 429)" })) })
    const outcome = await analyzeFile(user, file, deps)
    expect(outcome).toEqual({ ok: false, reason: "analysis_failed", error: "Too many requests (HTTP 429)", rateLimited: true })
  })

  it("passes on other AI failures without a rate-limit flag", async () => {
    const deps = fakeDeps({ analyze: vi.fn(async () => ({ success: false, error: "Bad key" })) })
    const outcome = await analyzeFile(user, file, deps)
    expect(outcome).toMatchObject({ ok: false, reason: "analysis_failed", rateLimited: false })
  })
})
