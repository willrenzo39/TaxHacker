import { Transaction } from "@/prisma/client"

// Tax-year maths for the yearly summary. Pure functions, so the year boundaries can be tested
// without a database. A year is named by the calendar year it ends in: with the Australian
// start of 1 July, tax year 2026 runs 1 July 2025 to 30 June 2026.

export const DEFAULT_TAX_YEAR_START = "07-01"
export const DEFAULT_TAX_TIMEZONE = "Australia/Brisbane"

export type YearStart = { month: number; day: number }

export type TaxYearRange = {
  endYear: number
  from: string // first day, yyyy-mm-dd
  to: string // last day, yyyy-mm-dd
  label: string // "2025-26", or "2026" for a calendar year
}

const pad = (n: number) => String(n).padStart(2, "0")

// "07-01" -> { month: 7, day: 1 }. Anything unreadable falls back to 1 July.
export function parseYearStart(value?: string | null): YearStart {
  const match = /^(\d{1,2})-(\d{1,2})$/.exec((value || "").trim())
  if (match) {
    const month = Number(match[1])
    const day = Number(match[2])
    // 28 is the latest start day that exists in every month, February included
    if (month >= 1 && month <= 12 && day >= 1 && day <= 28) return { month, day }
  }
  return { month: 7, day: 1 }
}

export function formatYearStart(start: YearStart): string {
  return `${pad(start.month)}-${pad(start.day)}`
}

export function isValidTimeZone(timeZone?: string | null): timeZone is string {
  if (!timeZone) return false
  try {
    new Intl.DateTimeFormat("en-AU", { timeZone })
    return true
  } catch {
    return false
  }
}

export function taxYearRange(endYear: number, start: YearStart): TaxYearRange {
  const startsOnJan1 = start.month === 1 && start.day === 1
  const fromYear = startsOnJan1 ? endYear : endYear - 1
  const from = `${fromYear}-${pad(start.month)}-${pad(start.day)}`

  // Last day is the day before the start date, in the end year
  const last = new Date(Date.UTC(fromYear + 1, start.month - 1, start.day) - 86_400_000)
  const to = `${last.getUTCFullYear()}-${pad(last.getUTCMonth() + 1)}-${pad(last.getUTCDate())}`
  const label = startsOnJan1 ? String(endYear) : `${fromYear}-${String(endYear).slice(-2)}`
  return { endYear, from, to, label }
}

// The calendar date a transaction falls on, as yyyy-mm-dd.
// A date saved without a time is stored at exactly UTC midnight and is a calendar date already,
// so it keeps its own day in every time zone. Anything with a time is read in the chosen zone.
export function calendarDateIn(date: Date, timeZone: string): string {
  if (
    date.getUTCHours() === 0 &&
    date.getUTCMinutes() === 0 &&
    date.getUTCSeconds() === 0 &&
    date.getUTCMilliseconds() === 0
  ) {
    return date.toISOString().slice(0, 10)
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ""
  return `${get("year")}-${get("month")}-${get("day")}`
}

export function taxYearOf(date: Date, start: YearStart, timeZone: string): number {
  const [year, month, day] = calendarDateIn(date, timeZone).split("-").map(Number)
  if (start.month === 1 && start.day === 1) return year
  const onOrAfterStart = month > start.month || (month === start.month && day >= start.day)
  return onOrAfterStart ? year + 1 : year
}

// A wider UTC window than the year itself, for the database query. The exact cut happens in
// summariseTaxYear, by the date in the chosen time zone.
export function queryWindow(range: TaxYearRange): { gte: Date; lte: Date } {
  const dayMs = 86_400_000
  return {
    gte: new Date(Date.parse(`${range.from}T00:00:00.000Z`) - 2 * dayMs),
    lte: new Date(Date.parse(`${range.to}T23:59:59.999Z`) + 2 * dayMs),
  }
}

export type TaxYearRow = {
  categoryCode: string
  count: number
  total: number // cents, in the report currency
  gst: number // cents, in the report currency
}

export type TaxYearSummary = {
  range: TaxYearRange
  currency: string
  expenses: TaxYearRow[]
  income: TaxYearRow[]
  expenseTotal: number
  expenseGst: number
  incomeTotal: number
  incomeGst: number
  // In the year but with no amount in the report currency, so left out of the totals
  notConverted: Transaction[]
  // Expenses with a GST amount read from the receipt
  withGst: number
  transactions: Transaction[]
}

// The amount in the report currency, in cents, or null when there isn't one.
export function amountIn(transaction: Transaction, currency: string): number | null {
  const want = currency.toUpperCase()
  if (transaction.convertedTotal !== null && transaction.convertedCurrencyCode?.toUpperCase() === want) {
    return transaction.convertedTotal
  }
  if (transaction.total !== null && transaction.currencyCode?.toUpperCase() === want) {
    return transaction.total
  }
  return null
}

// GST (stored as the "vat" field, in the receipt's currency and in whole units such as "1.12"),
// turned into cents in the report currency at the same rate as the total.
export function gstIn(transaction: Transaction, currency: string): number {
  const extra = (transaction.extra || {}) as Record<string, unknown>
  const raw = extra.vat
  const value = typeof raw === "number" ? raw : parseFloat(String(raw ?? ""))
  if (!Number.isFinite(value) || value <= 0) return 0
  const gstCents = Math.round(value * 100)

  const converted = amountIn(transaction, currency)
  if (converted === null) return 0
  if (transaction.currencyCode?.toUpperCase() === currency.toUpperCase() || !transaction.total) return gstCents
  return Math.round((gstCents * converted) / transaction.total)
}

function addRow(rows: Map<string, TaxYearRow>, categoryCode: string, total: number, gst: number) {
  const row = rows.get(categoryCode) || { categoryCode, count: 0, total: 0, gst: 0 }
  row.count += 1
  row.total += total
  row.gst += gst
  rows.set(categoryCode, row)
}

const byTotal = (a: TaxYearRow, b: TaxYearRow) => b.total - a.total

export function summariseTaxYear(
  transactions: Transaction[],
  range: TaxYearRange,
  currency: string,
  timeZone: string
): TaxYearSummary {
  const expenses = new Map<string, TaxYearRow>()
  const income = new Map<string, TaxYearRow>()
  const notConverted: Transaction[] = []
  const inYear: Transaction[] = []
  let withGst = 0

  for (const transaction of transactions) {
    if (!transaction.issuedAt) continue
    const date = calendarDateIn(transaction.issuedAt, timeZone)
    if (date < range.from || date > range.to) continue
    inYear.push(transaction)

    const amount = amountIn(transaction, currency)
    if (amount === null) {
      notConverted.push(transaction)
      continue
    }
    const gst = gstIn(transaction, currency)
    const category = transaction.categoryCode || "uncategorised"
    if (transaction.type === "income") {
      addRow(income, category, amount, gst)
    } else {
      addRow(expenses, category, amount, gst)
      if (gst > 0) withGst += 1
    }
  }

  const expenseRows = [...expenses.values()].sort(byTotal)
  const incomeRows = [...income.values()].sort(byTotal)
  const sum = (rows: TaxYearRow[], key: "total" | "gst") => rows.reduce((acc, row) => acc + row[key], 0)

  inYear.sort((a, b) => (a.issuedAt?.getTime() ?? 0) - (b.issuedAt?.getTime() ?? 0))

  return {
    range,
    currency: currency.toUpperCase(),
    expenses: expenseRows,
    income: incomeRows,
    expenseTotal: sum(expenseRows, "total"),
    expenseGst: sum(expenseRows, "gst"),
    incomeTotal: sum(incomeRows, "total"),
    incomeGst: sum(incomeRows, "gst"),
    notConverted,
    withGst,
    transactions: inYear,
  }
}

// Text that a spreadsheet would run as a formula (a merchant name starting with "=", say) gets a
// leading apostrophe, so opening the CSV in Excel can't run it.
export function csvText(value: string | null | undefined): string {
  const text = value ?? ""
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
}
