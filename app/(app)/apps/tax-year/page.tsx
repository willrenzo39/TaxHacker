import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { getCurrentUser } from "@/lib/auth"
import { calendarDateIn, TaxYearRow } from "@/lib/tax-year"
import { formatCurrency } from "@/lib/utils"
import { getCategories } from "@/models/categories"
import Link from "next/link"
import { YearSettingsForm } from "./components/year-settings-form"
import { loadTaxYear } from "./load"
import { manifest } from "./manifest"

function SummaryTable({
  title,
  rows,
  total,
  gst,
  currency,
  names,
}: {
  title: string
  rows: TaxYearRow[]
  total: number
  gst: number
  currency: string
  names: Record<string, string>
}) {
  if (rows.length === 0) return null
  return (
    <section className="space-y-2">
      <h3 className="text-xl font-semibold">{title}</h3>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Category</TableHead>
            <TableHead className="text-right">Items</TableHead>
            <TableHead className="text-right">Total ({currency})</TableHead>
            <TableHead className="text-right">GST ({currency})</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.categoryCode}>
              <TableCell>{names[row.categoryCode] || row.categoryCode}</TableCell>
              <TableCell className="text-right">{row.count}</TableCell>
              <TableCell className="text-right">{formatCurrency(row.total, currency)}</TableCell>
              <TableCell className="text-right">{formatCurrency(row.gst, currency)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell>Total</TableCell>
            <TableCell className="text-right">{rows.reduce((n, row) => n + row.count, 0)}</TableCell>
            <TableCell className="text-right">{formatCurrency(total, currency)}</TableCell>
            <TableCell className="text-right">{formatCurrency(gst, currency)}</TableCell>
          </TableRow>
        </TableFooter>
      </Table>
    </section>
  )
}

export default async function TaxYearApp({ searchParams }: { searchParams: Promise<{ year?: string }> }) {
  const user = await getCurrentUser()
  const { year } = await searchParams
  const { summary, start, timeZone, currentYear } = await loadTaxYear(user.id, year)
  const categories = await getCategories(user.id)
  const names = Object.fromEntries(categories.map((c) => [c.code, c.name]))
  const { range, currency } = summary
  const expenseCount = summary.expenses.reduce((n, row) => n + row.count, 0)

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-3xl font-bold tracking-tight">
          {manifest.icon} {manifest.name}
        </h2>
        <div className="flex items-center gap-2">
          <Button asChild variant="outline">
            <Link href={`/apps/tax-year?year=${range.endYear - 1}`}>Previous year</Link>
          </Button>
          {range.endYear < currentYear && (
            <Button asChild variant="outline">
              <Link href={`/apps/tax-year?year=${range.endYear + 1}`}>Next year</Link>
            </Button>
          )}
          <Button asChild>
            <a href={`/apps/tax-year/csv?year=${range.endYear}`}>Download CSV</a>
          </Button>
        </div>
      </header>

      <div className="space-y-1">
        <p className="text-2xl font-semibold">Tax year {range.label}</p>
        <p className="text-muted-foreground">
          {range.from} to {range.to}, by the receipt date in {timeZone}. Amounts in {currency}.
        </p>
      </div>

      <SummaryTable
        title="Expenses"
        rows={summary.expenses}
        total={summary.expenseTotal}
        gst={summary.expenseGst}
        currency={currency}
        names={names}
      />
      {expenseCount > 0 && (
        <p className="text-sm text-muted-foreground">
          GST was read from {summary.withGst} of {expenseCount} expenses. The rest show no GST, either because the
          receipt had none (most overseas software) or because it was not read.
        </p>
      )}
      <SummaryTable
        title="Income"
        rows={summary.income}
        total={summary.incomeTotal}
        gst={summary.incomeGst}
        currency={currency}
        names={names}
      />

      {summary.transactions.length === 0 && <p>No transactions are dated in this tax year.</p>}

      {summary.notConverted.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-xl font-semibold">Left out of the totals</h3>
          <p className="text-sm text-muted-foreground">
            These have no amount in {currency}. Open each one and fill in the converted total.
          </p>
          <ul className="list-disc pl-6 text-sm">
            {summary.notConverted.map((t) => (
              <li key={t.id}>
                <Link className="underline" href={`/transactions/${t.id}`}>
                  {t.merchant || t.name || "Untitled"}
                </Link>{" "}
                {t.issuedAt ? calendarDateIn(t.issuedAt, timeZone) : ""}{" "}
                {t.total !== null && t.currencyCode ? formatCurrency(t.total, t.currencyCode) : ""}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-2 border-t pt-6">
        <h3 className="text-lg font-semibold">Tax year settings</h3>
        <YearSettingsForm month={start.month} day={start.day} timeZone={timeZone} />
      </section>
    </div>
  )
}
