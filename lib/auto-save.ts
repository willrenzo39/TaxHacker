import { transactionFormSchema } from "@/forms/transactions"
import { prisma } from "@/lib/db"
import { ExchangeRate, getExchangeRate } from "@/lib/currency/rates"
import { moveUnsortedFileToTransaction } from "@/lib/transaction-files"
import { getSettings } from "@/models/settings"
import { createTransaction, findDuplicateTransaction, TransactionData, TransactionDb } from "@/models/transactions"
import { File, Transaction, User } from "@/prisma/client"

// Saves a file the AI has just read as an expense, with no browser.
// Only a complete, new expense is saved. Anything else stays in Unsorted, prefilled with
// what the AI read, for a manual check. The note carries a marker for the monthly check.

export const AUTO_SAVE_MARKER = "Auto-saved from email"

export type AutoSaveKept =
  | "missing_total"
  | "missing_date"
  | "missing_merchant"
  | "not_expense"
  | "invalid"
  | "duplicate"
  | "no_rate"

export type AutoSaveOutcome = { saved: true; transaction: Transaction } | { saved: false; kept: AutoSaveKept; detail?: string }

export type AutoSaveDeps = {
  getSettings: typeof getSettings
  findDuplicate: typeof findDuplicateTransaction
  getRate: (from: string, to: string, date: Date) => Promise<ExchangeRate | null>
  create: typeof createTransaction
  moveFile: typeof moveUnsortedFileToTransaction
  now: () => Date
  /**
   * Runs fn while holding a per-user lock, so two overlapping syncs can't both pass the duplicate check.
   * fn gets the database client to use while the lock is held, and must use only that one.
   */
  withUserLock: <T>(userId: string, fn: (db: TransactionDb) => Promise<T>) => Promise<T>
}

// A transaction-scoped Postgres advisory lock keyed on the user. A second sync waits here until
// the first one's expense is committed, so its duplicate check then finds it.
// The pool has one connection and this transaction holds it, so every query inside must go
// through tx, never the global client.
async function withUserLock<T>(userId: string, fn: (db: TransactionDb) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`auto-save:${userId}`}))`
      return fn(tx)
    },
    { maxWait: 30_000, timeout: 60_000 }
  )
}

const defaultDeps: AutoSaveDeps = {
  getSettings,
  findDuplicate: findDuplicateTransaction,
  getRate: getExchangeRate,
  create: createTransaction,
  moveFile: moveUnsortedFileToTransaction,
  now: () => new Date(),
  withUserLock,
}

function asFormValue(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  return JSON.stringify(value)
}

export async function autoSaveAnalyzedFile(
  user: User,
  file: File,
  output: Record<string, unknown>,
  deps: AutoSaveDeps = defaultDeps
): Promise<AutoSaveOutcome> {
  const settings = await deps.getSettings(user.id)
  const defaultCurrency = settings.default_currency

  // Same starting values as the Unsorted form, then whatever the AI read on top
  const values: Record<string, string> = {
    name: file.filename,
    type: settings.default_type || "expense",
    currencyCode: defaultCurrency,
    categoryCode: settings.default_category,
    projectCode: settings.default_project,
  }
  for (const [key, value] of Object.entries(output)) {
    const formValue = asFormValue(value)
    if (formValue !== undefined && formValue !== "") values[key] = formValue
  }
  for (const key of Object.keys(values)) {
    if (values[key] === undefined || values[key] === "") delete values[key]
  }

  let data: TransactionData
  try {
    const parsed = transactionFormSchema.safeParse(values)
    if (!parsed.success) return { saved: false, kept: "invalid", detail: parsed.error.message }
    data = parsed.data
  } catch (error) {
    return { saved: false, kept: "invalid", detail: error instanceof Error ? error.message : String(error) }
  }

  if (!data.total || data.total <= 0) return { saved: false, kept: "missing_total" }
  if (!data.issuedAt) return { saved: false, kept: "missing_date" }
  if (!data.merchant || !String(data.merchant).trim()) return { saved: false, kept: "missing_merchant" }
  if (data.type !== "expense") return { saved: false, kept: "not_expense", detail: String(data.type) }

  const issuedAt = data.issuedAt instanceof Date ? data.issuedAt : new Date(data.issuedAt)
  if (isNaN(issuedAt.getTime())) return { saved: false, kept: "invalid", detail: "unreadable date" }

  const currency = String(data.currencyCode || defaultCurrency).toUpperCase()
  data.currencyCode = currency

  const today = deps.now().toISOString().slice(0, 10)
  let marker = `${AUTO_SAVE_MARKER} on ${today}.`

  if (defaultCurrency && currency !== defaultCurrency.toUpperCase()) {
    const rate = await deps.getRate(currency, defaultCurrency, issuedAt)
    if (!rate) return { saved: false, kept: "no_rate", detail: `${currency} to ${defaultCurrency}` }
    data.convertedTotal = Math.round(data.total * rate.rate)
    data.convertedCurrencyCode = defaultCurrency
    marker += ` Rate 1 ${currency} = ${rate.rate} ${defaultCurrency} (${rate.source}, rate for ${rate.date}).`
  } else {
    data.convertedTotal = data.total
    data.convertedCurrencyCode = currency
  }

  data.note = data.note ? `${data.note}\n${marker}` : marker

  // Only the duplicate check and the insert need the lock. The file is moved after the
  // expense is committed, on the normal client, once the lock's connection is free again.
  const transaction = await deps.withUserLock(user.id, async (db): Promise<Transaction | null> => {
    if (await deps.findDuplicate(user.id, data, db)) return null
    return deps.create(user.id, data, db)
  })
  if (!transaction) return { saved: false, kept: "duplicate" }

  await deps.moveFile(user, file, transaction)
  return { saved: true, transaction }
}
