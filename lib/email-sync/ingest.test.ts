import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

// --- import-time mocks so importing ./ingest doesn't run config Zod validation or create a Prisma client ---
vi.mock("@/lib/uploads", () => ({ ingestUnsortedFile: vi.fn() }))
vi.mock("@/lib/db", () => {
  // applyResult now locks + re-reads inside a transaction; provide a tx with $queryRaw + update.
  const tx = { $queryRaw: vi.fn(async () => [{ data: { servers: [] } }]), appData: { update: vi.fn() } }
  return {
    prisma: { appData: { findMany: vi.fn() }, $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(tx)) },
  }
})
vi.mock("@/lib/files", () => ({ getDirectorySize: vi.fn(), getUserUploadsDirectory: vi.fn(() => "dir") }))
vi.mock("@/models/users", () => ({ updateUser: vi.fn() }))
vi.mock("@/lib/email-sync/imap-client", () => ({ realImapClient: { fetchMessages: vi.fn() } }))
vi.mock("@/lib/analyze-file", () => ({ analyzeFile: vi.fn() }))
vi.mock("@/lib/auto-save", () => ({ autoSaveAnalyzedFile: vi.fn() }))

const { syncServer, runEmailSync } = await import("./ingest")
import { prisma } from "@/lib/db"
import { realImapClient } from "@/lib/email-sync/imap-client"
import { getDirectorySize } from "@/lib/files"
import { ingestUnsortedFile } from "@/lib/uploads"
import { File, User } from "@/prisma/client"
import { EmailServer, ImapClient, ImapMessage } from "./types"

beforeAll(() => {
  process.env.BETTER_AUTH_SECRET = "test-secret-key-for-encryption-unit-tests"
})

const user = { id: "user-1", email: "u@example.com", storageUsed: 0, storageLimit: -1 } as unknown as User

function makeServer(overrides: Partial<EmailServer> = {}): EmailServer {
  return {
    id: "srv-1", name: "Inbox", provider: "custom", host: "imap.example.com", port: 993,
    username: "u@example.com", password: "plaintext-pw", useSSL: true, isActive: true,
    status: "pending", allowedExtensions: [".pdf"], syncInterval: 1,
    addedAt: "2026-06-01T00:00:00.000Z", ...overrides,
  }
}

function fakeClient(messages: ImapMessage[]): ImapClient {
  return { fetchMessages: vi.fn(async () => messages) }
}

describe("syncServer", () => {
  it("ingests matching attachments and advances the UID watermark", async () => {
    const ingested: { filename: string }[] = []
    const messages: ImapMessage[] = [
      {
        uid: 10, messageId: "<a@x>", subject: "Invoice", from: "biz@x.com", date: new Date(),
        attachments: [
          { filename: "invoice.pdf", contentType: "application/pdf", content: Buffer.from("pdf"), size: 3 },
          { filename: "logo.gif", contentType: "image/gif", content: Buffer.from("gif"), size: 3 },
        ],
      },
      { uid: 12, attachments: [{ filename: "receipt.pdf", contentType: "application/pdf", content: Buffer.from("r"), size: 1 }] },
    ]

    const result = await syncServer(makeServer(), user, {
      client: fakeClient(messages),
      ingest: async (_u, input) => { ingested.push(input); return { id: "f", ...input } as unknown as File },
    })

    expect(ingested.map((i) => i.filename)).toEqual(["invoice.pdf", "receipt.pdf"])
    expect(result.processed).toBe(2)
    expect(result.lastProcessedUid).toBe(12)
    expect(result.status).toBe("connected")
  })

  it("does not advance the watermark when there are no new messages", async () => {
    const result = await syncServer(makeServer({ lastProcessedUid: 5 }), user, {
      client: fakeClient([]), ingest: async () => ({}) as unknown as File,
    })
    expect(result.processed).toBe(0)
    expect(result.lastProcessedUid).toBe(5)
    expect(result.status).toBe("connected")
  })

  it("skips messages at or below the watermark (defends against the IMAP `UID n:*` re-fetch quirk)", async () => {
    const ingested: { filename: string }[] = []
    // Some servers (Gmail/Dovecot) return the highest existing UID for `UID (last+1):*`
    // when there is no newer mail — re-delivering the watermark message.
    const result = await syncServer(makeServer({ lastProcessedUid: 603 }), user, {
      client: fakeClient([
        { uid: 603, attachments: [{ filename: "dup.pdf", contentType: "application/pdf", content: Buffer.from("x"), size: 1 }] },
      ]),
      ingest: async (_u, input) => { ingested.push(input); return { id: "f" } as unknown as File },
    })
    expect(ingested).toHaveLength(0)
    expect(result.processed).toBe(0)
    expect(result.lastProcessedUid).toBe(603)
  })

  it("returns a friendly error when the stored password cannot be decrypted", async () => {
    const result = await syncServer(makeServer({ password: "v1:bad:bad:bad", lastProcessedUid: 9 }), user, {
      client: fakeClient([]),
      ingest: async () => ({}) as unknown as File,
    })
    expect(result.status).toBe("error")
    expect(result.errorMessage).toMatch(/could not be decrypted/i)
    expect(result.lastProcessedUid).toBe(9)
  })

  it("reports error status and keeps the old watermark on client failure", async () => {
    const result = await syncServer(makeServer({ lastProcessedUid: 7 }), user, {
      client: { fetchMessages: vi.fn(async () => { throw new Error("auth failed") }) },
      ingest: async () => ({}) as unknown as File,
    })
    expect(result.status).toBe("error")
    expect(result.errorMessage).toContain("auth failed")
    expect(result.lastProcessedUid).toBe(7)
  })
})

describe("runEmailSync storage recompute guard", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(prisma.appData.findMany).mockResolvedValue([
      { userId: "u1", user, data: { servers: [makeServer()] } },
    ] as unknown as File)
  })

  it("skips getDirectorySize when nothing was ingested (regression: ENOENT on missing uploads dir)", async () => {
    vi.mocked(realImapClient.fetchMessages).mockResolvedValue([]) // 0 attachments
    await runEmailSync()
    expect(getDirectorySize).not.toHaveBeenCalled()
  })

  it("recomputes storage when at least one attachment was ingested", async () => {
    vi.mocked(realImapClient.fetchMessages).mockResolvedValue([
      { uid: 20, attachments: [{ filename: "a.pdf", contentType: "application/pdf", content: Buffer.from("x"), size: 1 }] },
    ])
    vi.mocked(ingestUnsortedFile).mockResolvedValue({ id: "f" } as unknown as File)
    vi.mocked(getDirectorySize).mockResolvedValue(123)
    await runEmailSync()
    expect(getDirectorySize).toHaveBeenCalledTimes(1)
  })

  it("cron run (respectInterval) skips a server still within its syncInterval", async () => {
    vi.mocked(prisma.appData.findMany).mockResolvedValue([
      { userId: "u1", user, data: { servers: [makeServer({ lastSyncedAt: new Date().toISOString(), syncInterval: 6 })] } },
    ] as unknown as File)
    const results = await runEmailSync({ respectInterval: true })
    expect(realImapClient.fetchMessages).not.toHaveBeenCalled()
    expect(results).toHaveLength(0)
  })

  it("treats syncInterval as MINUTES: a server synced 90 min ago with interval 60 is not throttled", async () => {
    vi.mocked(prisma.appData.findMany).mockResolvedValue([
      {
        userId: "u1",
        user,
        data: { servers: [makeServer({ lastSyncedAt: new Date(Date.now() - 90 * 60_000).toISOString(), syncInterval: 60 })] },
      },
    ] as unknown as File)
    vi.mocked(realImapClient.fetchMessages).mockResolvedValue([])
    await runEmailSync({ respectInterval: true })
    expect(realImapClient.fetchMessages).toHaveBeenCalledTimes(1)
  })

  it("manual sync (no respectInterval) bypasses the interval throttle", async () => {
    vi.mocked(prisma.appData.findMany).mockResolvedValue([
      { userId: "u1", user, data: { servers: [makeServer({ lastSyncedAt: new Date().toISOString(), syncInterval: 6 })] } },
    ] as unknown as File)
    vi.mocked(realImapClient.fetchMessages).mockResolvedValue([])
    await runEmailSync({ userId: "u1" })
    expect(realImapClient.fetchMessages).toHaveBeenCalledTimes(1)
  })
})

describe("syncServer with autoAnalyze", () => {
  const receipt = (uid: number, name: string): ImapMessage => ({
    uid,
    attachments: [{ filename: name, contentType: "application/pdf", content: Buffer.from(name), size: name.length }],
  })
  const ingestAsFile = async (_u: User, input: { filename: string }) =>
    ({ id: `file-${input.filename}`, filename: input.filename }) as unknown as File

  it("does not call the AI when the mailbox has it switched off", async () => {
    const analyze = vi.fn()
    const result = await syncServer(makeServer(), user, {
      client: fakeClient([receipt(1, "a.pdf")]),
      ingest: ingestAsFile,
      analyze,
    })
    expect(analyze).not.toHaveBeenCalled()
    expect(result.analysis).toBeUndefined()
  })

  it("reads each new attachment with a fake LLM and totals the tokens", async () => {
    const analyze = vi.fn(async (_u: User, file: File) => ({
      ok: true as const,
      data: { output: { name: file.filename }, tokensUsed: 100 },
    }))
    const result = await syncServer(makeServer({ autoAnalyze: true }), user, {
      client: fakeClient([receipt(1, "a.pdf"), receipt(2, "b.pdf")]),
      ingest: ingestAsFile,
      analyze,
    })
    expect(analyze.mock.calls.map(([, f]) => f.id)).toEqual(["file-a.pdf", "file-b.pdf"])
    expect(result).toMatchObject({
      status: "connected",
      processed: 2,
      lastProcessedUid: 2,
      analysis: { analyzed: 2, failed: 0, skipped: 0, tokensUsed: 200 },
    })
  })

  it("keeps syncing when the AI fails, and leaves the file for a manual read", async () => {
    const analyze = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: "analysis_failed", error: "Bad key", rateLimited: false })
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ ok: true, data: { output: {}, tokensUsed: 50 } })
    const result = await syncServer(makeServer({ autoAnalyze: true }), user, {
      client: fakeClient([receipt(1, "a.pdf"), receipt(2, "b.pdf"), receipt(3, "c.pdf")]),
      ingest: ingestAsFile,
      analyze,
    })
    expect(result).toMatchObject({
      status: "connected",
      processed: 3,
      lastProcessedUid: 3,
      analysis: { analyzed: 1, failed: 2, skipped: 0, tokensUsed: 50 },
    })
  })

  it("stops reading after a rate limit and counts the rest as left for later", async () => {
    const analyze = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: "analysis_failed", error: "(HTTP 429)", rateLimited: true })
    const result = await syncServer(makeServer({ autoAnalyze: true }), user, {
      client: fakeClient([receipt(1, "a.pdf"), receipt(2, "b.pdf"), receipt(3, "c.pdf")]),
      ingest: ingestAsFile,
      analyze,
    })
    expect(analyze).toHaveBeenCalledTimes(1)
    expect(result.analysis).toEqual({ analyzed: 0, failed: 1, skipped: 2, tokensUsed: 0, saved: 0, kept: 0 })
    expect(result.lastProcessedUid).toBe(3)
  })

  it("passes the scan balance left after each read to the next one", async () => {
    const balances: number[] = []
    const analyze = vi.fn(async (u: User) => {
      balances.push(u.aiBalance)
      return { ok: true as const, data: { output: {}, tokensUsed: 10 } }
    })
    await syncServer(makeServer({ autoAnalyze: true }), { ...user, aiBalance: 2 } as User, {
      client: fakeClient([receipt(1, "a.pdf"), receipt(2, "b.pdf"), receipt(3, "c.pdf")]),
      ingest: ingestAsFile,
      analyze,
    })
    expect(balances).toEqual([2, 1, 0])
  })
  it("does not save anything when only the AI read is switched on", async () => {
    const analyze = vi.fn(async () => ({ ok: true as const, data: { output: { total: "10" }, tokensUsed: 10 } }))
    const save = vi.fn()
    const result = await syncServer(makeServer({ autoAnalyze: true }), user, {
      client: fakeClient([receipt(1, "a.pdf")]),
      ingest: ingestAsFile,
      analyze,
      save,
    })
    expect(save).not.toHaveBeenCalled()
    expect(result.analysis).toMatchObject({ analyzed: 1, saved: 0, kept: 0 })
  })

  it("saves complete reads and counts the ones left in Unsorted", async () => {
    const analyze = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, data: { output: { total: "10" }, tokensUsed: 10 } })
      .mockResolvedValueOnce({ ok: false, reason: "analysis_failed", error: "Bad read", rateLimited: false })
      .mockResolvedValueOnce({ ok: true, data: { output: { total: "20" }, tokensUsed: 10 } })
      .mockResolvedValueOnce({ ok: true, data: { output: { total: "30" }, tokensUsed: 10 } })
    const save = vi
      .fn()
      .mockResolvedValueOnce({ saved: true, transaction: { id: "t1" } })
      .mockResolvedValueOnce({ saved: false, kept: "duplicate" })
      .mockRejectedValueOnce(new Error("disk full"))
    const result = await syncServer(makeServer({ autoAnalyze: true, autoSave: true }), user, {
      client: fakeClient([receipt(1, "a.pdf"), receipt(2, "b.pdf"), receipt(3, "c.pdf"), receipt(4, "d.pdf")]),
      ingest: ingestAsFile,
      analyze,
      save,
    })
    // Only the three good reads are offered for saving, with what the AI read
    expect(save.mock.calls.map(([, f, output]) => [f.id, output])).toEqual([
      ["file-a.pdf", { total: "10" }],
      ["file-c.pdf", { total: "20" }],
      ["file-d.pdf", { total: "30" }],
    ])
    expect(result).toMatchObject({
      status: "connected",
      lastProcessedUid: 4,
      analysis: { analyzed: 3, failed: 1, saved: 1, kept: 2 },
    })
  })
})

describe("syncServer with body receipts", () => {
  const ingestAsFile = vi.fn(async (_u: User, input: { filename: string }) =>
    ({ id: `file-${input.filename}`, filename: input.filename }) as unknown as File
  )
  const renderBody = vi.fn(async () => Buffer.from("%PDF-fake"))

  beforeEach(() => {
    ingestAsFile.mockClear()
    renderBody.mockClear()
  })

  const bodyOnly = (uid: number, fromAddress: string): ImapMessage => ({
    uid,
    subject: "Your receipt",
    from: `Shop <${fromAddress}>`,
    fromAddress,
    date: new Date("2026-11-03T00:00:00.000Z"),
    text: "Total paid $12.34",
    attachments: [],
  })

  it("imports an HTML-only receipt from a listed sender as a PDF", async () => {
    const result = await syncServer(makeServer({ bodyReceiptSenders: ["linear.app"] }), user, {
      client: fakeClient([bodyOnly(5, "billing@linear.app")]),
      ingest: ingestAsFile,
      renderBody,
    })
    expect(renderBody).toHaveBeenCalledWith(
      expect.objectContaining({ subject: "Your receipt", text: "Total paid $12.34" })
    )
    expect(ingestAsFile).toHaveBeenCalledWith(
      user,
      expect.objectContaining({
        filename: "your-receipt.pdf",
        mimetype: "application/pdf",
        buffer: Buffer.from("%PDF-fake"),
        metadata: expect.objectContaining({ source: "email-body" }),
      })
    )
    expect(result).toMatchObject({ processed: 1, fromBody: 1, lastProcessedUid: 5 })
  })

  it("ignores a body-only email from a sender who isn't listed", async () => {
    const result = await syncServer(makeServer({ bodyReceiptSenders: ["linear.app"] }), user, {
      client: fakeClient([bodyOnly(6, "news@example.com")]),
      ingest: ingestAsFile,
      renderBody,
    })
    expect(renderBody).not.toHaveBeenCalled()
    expect(ingestAsFile).not.toHaveBeenCalled()
    expect(result).toMatchObject({ processed: 0, lastProcessedUid: 6 })
    expect(result.fromBody).toBeUndefined()
  })

  it("skips the body when the same email had a receipt attachment", async () => {
    const message = {
      ...bodyOnly(7, "billing@linear.app"),
      attachments: [{ filename: "receipt.pdf", contentType: "application/pdf", content: Buffer.from("r"), size: 1 }],
    }
    const result = await syncServer(makeServer({ bodyReceiptSenders: ["linear.app"] }), user, {
      client: fakeClient([message]),
      ingest: ingestAsFile,
      renderBody,
    })
    expect(renderBody).not.toHaveBeenCalled()
    expect(ingestAsFile).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ processed: 1 })
  })

  it("does nothing with bodies when no senders are listed", async () => {
    await syncServer(makeServer(), user, {
      client: fakeClient([bodyOnly(8, "billing@linear.app")]),
      ingest: ingestAsFile,
      renderBody,
    })
    expect(renderBody).not.toHaveBeenCalled()
  })
})

