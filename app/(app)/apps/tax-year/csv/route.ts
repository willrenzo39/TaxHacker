import { getCurrentUser } from "@/lib/auth"
import { amountIn, calendarDateIn, csvText, gstIn } from "@/lib/tax-year"
import { getCategories } from "@/models/categories"
import { format } from "@fast-csv/format"
import { NextResponse } from "next/server"
import { loadTaxYear } from "../load"

const cents = (value: number | null) => (value === null ? "" : (value / 100).toFixed(2))

// One row per transaction in the tax year, then the category totals, for an accountant.
export async function GET(request: Request) {
  const user = await getCurrentUser()
  const year = new URL(request.url).searchParams.get("year")
  const { summary, timeZone } = await loadTaxYear(user.id, year)
  const categories = await getCategories(user.id)
  const names = Object.fromEntries(categories.map((c) => [c.code, c.name]))
  const { currency, range } = summary

  const rows: string[][] = [
    [
      "Date",
      "Type",
      "Merchant",
      "Description",
      "Category",
      `Amount (${currency})`,
      `GST (${currency})`,
      "Original amount",
      "Original currency",
      "Note",
    ],
  ]
  for (const t of summary.transactions) {
    const amount = amountIn(t, currency)
    rows.push([
      t.issuedAt ? calendarDateIn(t.issuedAt, timeZone) : "",
      t.type || "",
      csvText(t.merchant),
      csvText(t.name || t.description),
      csvText(names[t.categoryCode || ""] || t.categoryCode),
      cents(amount),
      amount === null ? "" : cents(gstIn(t, currency)),
      cents(t.total),
      t.currencyCode || "",
      csvText(t.note),
    ])
  }

  rows.push([])
  rows.push(["Totals by category", "Type", "", "", "Category", `Amount (${currency})`, `GST (${currency})`])
  for (const [type, list] of [
    ["expense", summary.expenses],
    ["income", summary.income],
  ] as const) {
    for (const row of list) {
      rows.push([
        "",
        type,
        "",
        "",
        csvText(names[row.categoryCode] || row.categoryCode),
        cents(row.total),
        cents(row.gst),
      ])
    }
  }
  if (summary.notConverted.length > 0) {
    rows.push([])
    rows.push([`${summary.notConverted.length} transactions have no ${currency} amount and are left out of the totals`])
  }

  const csv = await new Promise<string>((resolve, reject) => {
    const chunks: string[] = []
    const stream = format({ writeBOM: true })
    stream.on("data", (chunk) => chunks.push(chunk.toString()))
    stream.on("end", () => resolve(chunks.join("")))
    stream.on("error", reject)
    rows.forEach((row) => stream.write(row))
    stream.end()
  })

  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="tax-year-${range.label}.csv"`,
    },
  })
}
