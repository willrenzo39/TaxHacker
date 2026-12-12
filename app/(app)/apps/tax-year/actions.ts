"use server"

import { getCurrentUser } from "@/lib/auth"
import { formatYearStart, isValidTimeZone, parseYearStart } from "@/lib/tax-year"
import { updateSettings } from "@/models/settings"
import { revalidatePath } from "next/cache"
import { TAX_TIMEZONE_SETTING, TAX_YEAR_START_SETTING } from "./load"

export async function saveTaxYearSettingsAction(
  _prev: { error?: string; saved?: boolean } | null,
  formData: FormData
): Promise<{ error?: string; saved?: boolean }> {
  const user = await getCurrentUser()
  const month = Number(formData.get("month"))
  const day = Number(formData.get("day"))
  const timeZone = String(formData.get("timeZone") || "").trim()

  if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(day) || day < 1 || day > 28) {
    return { error: "Pick a start day between 1 and 28" }
  }
  if (!isValidTimeZone(timeZone)) {
    return { error: `"${timeZone}" isn't a time zone name, for example Australia/Brisbane` }
  }

  await updateSettings(user.id, TAX_YEAR_START_SETTING, formatYearStart(parseYearStart(`${month}-${day}`)))
  await updateSettings(user.id, TAX_TIMEZONE_SETTING, timeZone)
  revalidatePath("/apps/tax-year")
  return { saved: true }
}
