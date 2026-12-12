import { describe, expect, it, vi } from "vitest"

// Import-time mocks so loading ./auto-save doesn't parse config or open a database.
vi.mock("@/models/settings", () => ({ getSettings: vi.fn() }))
vi.mock("@/lib/db", () => ({ prisma: {} }))
vi.mock("@/models/transactions", () => ({ createTransaction: vi.fn(), findDuplicateTransaction: vi.fn() }))
vi.mock("@/lib/transaction-files", () => ({ moveUnsortedFileToTransaction: vi.fn() }))
vi.mock("@/lib/currency/rates", () => ({ getExchangeRate: vi.fn() }))

const { autoSaveAnalyzedFile, AUTO_SAVE_MARKER } = await import("./auto-save")
import { File, Transaction, User } from "@/prisma/client"
import type { AutoSaveDeps } from "./auto-save"
import type { TransactionData, TransactionDb } from "@/models/transactions"

const user = { id: "user-1" } as unknown as User
const file = { id: "file-1", filename: "receipt.pdf" } as unknown as File

// Stands in for the database client the lock hands to its callback
const lockedDb = { locked: true } as unknown as TransactionDb

const settings = {
  default_currency: "AUD",
  default_type: "expense",
  default_category: "other",
  default_project: "personal",
}

function fakeDeps(overrides: Partial<AutoSaveDeps> = {}) {
  const created: TransactionData[] = []
  const deps: AutoSaveDeps = {
    getSettings: vi.fn(async () => settings) as unknown as AutoSaveDeps["getSettings"],
    findDuplicate: vi.fn(async () => null) as unknown as AutoSaveDeps["findDuplicate"],
    getRate: vi.fn(async (_from: string, _to: string, date: Date) => ({
      rate: 1.5,
      source: "fake-rates",
      date: date.toISOString().slice(0, 10),
    })),
    create: vi.fn(async (_userId: string, data: TransactionData) => {
      created.push(data)
      return { id: "txn-1" } as unknown as Transaction
    }) as unknown as AutoSaveDeps["create"],
    moveFile: vi.fn(async () => undefined),
    now: () => new Date("2026-12-12T02:00:00.000Z"),
    withUserLock: vi.fn(async (_userId: string, fn: (db: TransactionDb) => Promise<unknown>) =>
      fn(lockedDb)
    ) as unknown as AutoSaveDeps["withUserLock"],
    ...overrides,
  }
  return { deps, created }
}

const usdReceipt = {
  name: "Linear subscription",
  merchant: "Linear Orbit, Inc.",
  total: "12.34",
  currencyCode: "USD",
  issuedAt: "2026-11-03",
  categoryCode: "software",
}

describe("autoSaveAnalyzedFile", () => {
  it("converts USD to AUD at the receipt date's rate and records the rate on the expense", async () => {
    const { deps, created } = fakeDeps()
    const outcome = await autoSaveAnalyzedFile(user, file, usdReceipt, deps)

    expect(outcome.saved).toBe(true)
    expect(deps.getRate).toHaveBeenCalledWith("USD", "AUD", new Date("2026-11-03T00:00:00.000Z"))
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({
      merchant: "Linear Orbit, Inc.",
      total: 1234,
      currencyCode: "USD",
      convertedTotal: 1851, // 12.34 x 1.5 = 18.51
      convertedCurrencyCode: "AUD",
      type: "expense",
      categoryCode: "software",
      projectCode: "personal",
    })
    expect(created[0].note).toBe(
      `${AUTO_SAVE_MARKER} on 2026-12-12. Rate 1 USD = 1.5 AUD (fake-rates, rate for 2026-11-03).`
    )
    expect(deps.moveFile).toHaveBeenCalledWith(user, file, { id: "txn-1" })
  })

  it("saves an AUD receipt without looking up a rate", async () => {
    const { deps, created } = fakeDeps()
    const outcome = await autoSaveAnalyzedFile(
      user,
      file,
      { merchant: "Cloudflare", total: 20, currencyCode: "aud", issuedAt: "2026-10-01", note: "Domain renewal" },
      deps
    )

    expect(outcome.saved).toBe(true)
    expect(deps.getRate).not.toHaveBeenCalled()
    expect(created[0]).toMatchObject({ total: 2000, currencyCode: "AUD", convertedTotal: 2000, convertedCurrencyCode: "AUD" })
    expect(created[0].note).toBe(`Domain renewal\n${AUTO_SAVE_MARKER} on 2026-12-12.`)
  })

  it("uses the default currency when the AI read none", async () => {
    const { deps, created } = fakeDeps()
    const { currencyCode: _ignored, ...noCurrency } = usdReceipt
    await autoSaveAnalyzedFile(user, file, noCurrency, deps)
    expect(deps.getRate).not.toHaveBeenCalled()
    expect(created[0]).toMatchObject({ total: 1234, currencyCode: "AUD" })
  })

  it.each([
    ["total", "missing_total"],
    ["issuedAt", "missing_date"],
    ["merchant", "missing_merchant"],
  ])("leaves the file in Unsorted when the AI read no %s", async (field, kept) => {
    const { deps } = fakeDeps()
    const output: Record<string, unknown> = { ...usdReceipt, [field]: "" }
    const outcome = await autoSaveAnalyzedFile(user, file, output, deps)
    expect(outcome).toEqual({ saved: false, kept })
    expect(deps.create).not.toHaveBeenCalled()
    expect(deps.moveFile).not.toHaveBeenCalled()
  })

  it("leaves a duplicate in Unsorted", async () => {
    const { deps } = fakeDeps({
      findDuplicate: vi.fn(async () => ({ id: "existing" })) as unknown as AutoSaveDeps["findDuplicate"],
    })
    const outcome = await autoSaveAnalyzedFile(user, file, usdReceipt, deps)
    expect(outcome).toEqual({ saved: false, kept: "duplicate" })
    expect(deps.findDuplicate).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({ total: 1234, merchant: "Linear Orbit, Inc.", currencyCode: "USD" }),
      lockedDb
    )
    expect(deps.create).not.toHaveBeenCalled()
  })

  it("leaves the file in Unsorted when no exchange rate can be found", async () => {
    const { deps } = fakeDeps({ getRate: vi.fn(async () => null) })
    const outcome = await autoSaveAnalyzedFile(user, file, usdReceipt, deps)
    expect(outcome).toMatchObject({ saved: false, kept: "no_rate" })
    expect(deps.create).not.toHaveBeenCalled()
  })

  it("leaves income and refunds in Unsorted", async () => {
    const { deps } = fakeDeps()
    const outcome = await autoSaveAnalyzedFile(user, file, { ...usdReceipt, type: "income" }, deps)
    expect(outcome).toMatchObject({ saved: false, kept: "not_expense" })
    expect(deps.create).not.toHaveBeenCalled()
  })

  it("leaves an unreadable total in Unsorted instead of throwing", async () => {
    const { deps } = fakeDeps()
    const outcome = await autoSaveAnalyzedFile(user, file, { ...usdReceipt, total: "twelve dollars" }, deps)
    expect(outcome).toMatchObject({ saved: false, kept: "invalid" })
    expect(deps.create).not.toHaveBeenCalled()
  })

  it("runs the duplicate check and the save together under the user's lock", async () => {
    // Two overlapping syncs: the fake lock runs them one after the other, and the second
    // one's duplicate check sees the expense the first one saved.
    const saved: TransactionData[] = []
    let queue = Promise.resolve()
    const lock = vi.fn(<T,>(_userId: string, fn: (db: TransactionDb) => Promise<T>) => {
      const run = queue.then(() => fn(lockedDb))
      queue = run.then(() => undefined, () => undefined)
      return run
    })
    const { deps } = fakeDeps({
      withUserLock: lock as unknown as AutoSaveDeps["withUserLock"],
      findDuplicate: vi.fn(async () => (saved.length ? { id: "first" } : null)) as unknown as AutoSaveDeps["findDuplicate"],
      create: vi.fn(async (_u: string, data: TransactionData) => {
        await new Promise((r) => setTimeout(r, 5))
        saved.push(data)
        return { id: "txn-1" } as unknown as Transaction
      }) as unknown as AutoSaveDeps["create"],
    })
    const [first, second] = await Promise.all([
      autoSaveAnalyzedFile(user, file, usdReceipt, deps),
      autoSaveAnalyzedFile(user, { ...file, id: "file-2" } as File, usdReceipt, deps),
    ])
    expect(lock).toHaveBeenCalledWith("user-1", expect.any(Function))
    expect(first.saved).toBe(true)
    expect(second).toEqual({ saved: false, kept: "duplicate" })
    expect(saved).toHaveLength(1)
  })

  it("queries only through the lock's own client, and moves the file after the lock is let go", async () => {
    // The pool has one connection and the lock's transaction holds it, so a query on any
    // other client while the lock is held would wait forever.
    const events: string[] = []
    const { deps } = fakeDeps({
      withUserLock: vi.fn(async (_userId: string, fn: (db: TransactionDb) => Promise<unknown>) => {
        events.push("lock")
        const result = await fn(lockedDb)
        events.push("unlock")
        return result
      }) as unknown as AutoSaveDeps["withUserLock"],
      findDuplicate: vi.fn(async (_u: string, _d: TransactionData, db?: TransactionDb) => {
        events.push(db === lockedDb ? "find:locked" : "find:other")
        return null
      }) as unknown as AutoSaveDeps["findDuplicate"],
      create: vi.fn(async (_u: string, _d: TransactionData, db?: TransactionDb) => {
        events.push(db === lockedDb ? "create:locked" : "create:other")
        return { id: "txn-1" } as unknown as Transaction
      }) as unknown as AutoSaveDeps["create"],
      moveFile: vi.fn(async () => {
        events.push("move")
      }),
    })
    const outcome = await autoSaveAnalyzedFile(user, file, usdReceipt, deps)
    expect(outcome.saved).toBe(true)
    expect(events).toEqual(["lock", "find:locked", "create:locked", "unlock", "move"])
  })
})
