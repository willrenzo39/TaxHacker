import {
  DEFAULT_TAX_TIMEZONE,
  DEFAULT_TAX_YEAR_START,
  isValidTimeZone,
  parseYearStart,
  queryWindow,
  summariseTaxYear,
  taxYearOf,
  taxYearRange,
  TaxYearSummary,
  YearStart,
} from "@/lib/tax-year"
import { getSettings } from "@/models/settings"
import { getTransactionsIssuedBetween } from "@/models/transactions"

export const TAX_YEAR_START_SETTING = "tax_year_start"
export const TAX_TIMEZONE_SETTING = "tax_timezone"

export type TaxYearReport = {
  summary: TaxYearSummary
  start: YearStart
  timeZone: string
  currentYear: number
}

// Loads one tax year for the page and the CSV. year is the year it ends in; empty means the
// year we are in now.
export async function loadTaxYear(userId: string, year?: string | null): Promise<TaxYearReport> {
  const settings = await getSettings(userId)
  const start = parseYearStart(settings[TAX_YEAR_START_SETTING] || DEFAULT_TAX_YEAR_START)
  const timeZone = isValidTimeZone(settings[TAX_TIMEZONE_SETTING])
    ? settings[TAX_TIMEZONE_SETTING]
    : DEFAULT_TAX_TIMEZONE
  const currency = (settings.default_currency || "AUD").toUpperCase()

  const currentYear = taxYearOf(new Date(), start, timeZone)
  const asked = Number(year)
  const endYear = Number.isInteger(asked) && asked >= 1970 && asked <= 2200 ? asked : currentYear

  const range = taxYearRange(endYear, start)
  const transactions = await getTransactionsIssuedBetween(userId, queryWindow(range))
  return { summary: summariseTaxYear(transactions, range, currency, timeZone), start, timeZone, currentYear }
}
