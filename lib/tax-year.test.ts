import { describe, expect, it } from "vitest"
import { Transaction } from "@/prisma/client"
import {
  amountIn,
  calendarDateIn,
  csvText,
  gstIn,
  parseYearStart,
  queryWindow,
  summariseTaxYear,
  taxYearOf,
  taxYearRange,
} from "./tax-year"

const BRISBANE = "Australia/Brisbane"
const JULY = { month: 7, day: 1 }

function txn(overrides: Partial<Transaction>): Transaction {
  return {
    id: Math.random().toString(36).slice(2),
    type: "expense",
    total: 1000,
    currencyCode: "AUD",
    convertedTotal: 1000,
    convertedCurrencyCode: "AUD",
    categoryCode: "software",
    issuedAt: new Date("2026-03-01T00:00:00.000Z"),
    extra: {},
    ...overrides,
  } as unknown as Transaction
}

describe("tax year ranges", () => {
  it("names a 1 July year by the year it ends in", () => {
    expect(taxYearRange(2026, JULY)).toEqual({ endYear: 2026, from: "2025-07-01", to: "2026-06-30", label: "2025-26" })
  })

  it("handles a calendar year and a mid-month start", () => {
    expect(taxYearRange(2026, { month: 1, day: 1 })).toMatchObject({
      from: "2026-01-01",
      to: "2026-12-31",
      label: "2026",
    })
    expect(taxYearRange(2026, { month: 4, day: 6 })).toMatchObject({ from: "2025-04-06", to: "2026-04-05" })
  })

  it("reads the start setting and falls back to 1 July", () => {
    expect(parseYearStart("04-06")).toEqual({ month: 4, day: 6 })
    expect(parseYearStart("")).toEqual(JULY)
    expect(parseYearStart("13-01")).toEqual(JULY)
    expect(parseYearStart("02-30")).toEqual(JULY)
  })

  it("widens the database window by two days each side", () => {
    const window = queryWindow(taxYearRange(2026, JULY))
    expect(window.gte.toISOString()).toBe("2025-06-29T00:00:00.000Z")
    expect(window.lte.toISOString()).toBe("2026-07-02T23:59:59.999Z")
  })
})

describe("30 June and 1 July in Brisbane time", () => {
  it("keeps a date saved without a time on its own day", () => {
    // Date-only values are stored at UTC midnight, which is 10am in Brisbane
    expect(taxYearOf(new Date("2026-06-30T00:00:00.000Z"), JULY, BRISBANE)).toBe(2026)
    expect(taxYearOf(new Date("2026-07-01T00:00:00.000Z"), JULY, BRISBANE)).toBe(2027)
  })

  it("puts a receipt timed late on 30 June UTC into the next year, because it is 1 July in Brisbane", () => {
    const moment = new Date("2026-06-30T15:30:00.000Z") // 1:30am on 1 July in Brisbane
    expect(calendarDateIn(moment, BRISBANE)).toBe("2026-07-01")
    expect(taxYearOf(moment, JULY, BRISBANE)).toBe(2027)
  })

  it("keeps a date saved without a time on its own day in a zone west of UTC too", () => {
    const firstDay = new Date("2025-07-01T00:00:00.000Z")
    expect(calendarDateIn(firstDay, "America/Los_Angeles")).toBe("2025-07-01")
    expect(taxYearOf(firstDay, JULY, "America/Los_Angeles")).toBe(2026)
  })

  it("keeps a receipt timed at 11:59pm on 30 June Brisbane time in the year that ends", () => {
    const moment = new Date("2026-06-30T13:59:00.000Z")
    expect(taxYearOf(moment, JULY, BRISBANE)).toBe(2026)
  })

  it("summarises only the receipts dated inside the year", () => {
    const range = taxYearRange(2026, JULY)
    const summary = summariseTaxYear(
      [
        txn({ issuedAt: new Date("2025-06-30T00:00:00.000Z") }), // year before
        txn({ issuedAt: new Date("2025-07-01T00:00:00.000Z") }), // first day
        txn({ issuedAt: new Date("2026-06-30T00:00:00.000Z") }), // last day
        txn({ issuedAt: new Date("2026-06-30T15:30:00.000Z") }), // 1 July in Brisbane
      ],
      range,
      "AUD",
      BRISBANE
    )
    expect(summary.transactions).toHaveLength(2)
    expect(summary.expenseTotal).toBe(2000)
  })
})

describe("amounts and GST", () => {
  it("uses the converted AUD amount for a USD receipt, and the total for an AUD one", () => {
    expect(amountIn(txn({ total: 1234, currencyCode: "USD", convertedTotal: 1851 }), "AUD")).toBe(1851)
    expect(amountIn(txn({ total: 990, convertedTotal: null, convertedCurrencyCode: null }), "AUD")).toBe(990)
    expect(amountIn(txn({ currencyCode: "USD", convertedTotal: null, convertedCurrencyCode: null }), "AUD")).toBeNull()
  })

  it("reads GST from the VAT field and converts it at the receipt's rate", () => {
    expect(gstIn(txn({ total: 1100, convertedTotal: 1100, extra: { vat: "1.00" } }), "AUD")).toBe(100)
    expect(gstIn(txn({ total: 1100, currencyCode: "USD", convertedTotal: 1650, extra: { vat: "1.00" } }), "AUD")).toBe(
      150
    )
    expect(gstIn(txn({ extra: { vat: "" } }), "AUD")).toBe(0)
    expect(gstIn(txn({ extra: null }), "AUD")).toBe(0)
  })

  it("totals by category, keeps income apart, and lists receipts with no AUD amount", () => {
    const summary = summariseTaxYear(
      [
        txn({ categoryCode: "software", total: 2000, convertedTotal: 2000, extra: { vat: "1.82" } }),
        txn({ categoryCode: "software", total: 1000, convertedTotal: 1000 }),
        txn({ categoryCode: "travel", total: 5000, convertedTotal: 5000, extra: { vat: "4.55" } }),
        txn({ type: "income", categoryCode: "invoice", total: 10000, convertedTotal: 10000 }),
        txn({ currencyCode: "USD", convertedTotal: null, convertedCurrencyCode: null }),
      ],
      taxYearRange(2026, JULY),
      "AUD",
      BRISBANE
    )
    expect(summary.expenses).toEqual([
      { categoryCode: "travel", count: 1, total: 5000, gst: 455 },
      { categoryCode: "software", count: 2, total: 3000, gst: 182 },
    ])
    expect(summary.expenseTotal).toBe(8000)
    expect(summary.expenseGst).toBe(637)
    expect(summary.withGst).toBe(2)
    expect(summary.incomeTotal).toBe(10000)
    expect(summary.notConverted).toHaveLength(1)
  })
})

describe("csvText", () => {
  it("stops a spreadsheet from running text as a formula", () => {
    expect(csvText("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)")
    expect(csvText("-5 credit")).toBe("'-5 credit")
    expect(csvText("Linear Orbit, Inc.")).toBe("Linear Orbit, Inc.")
    expect(csvText(null)).toBe("")
  })
})
