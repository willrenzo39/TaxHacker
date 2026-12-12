"use client"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useActionState } from "react"
import { saveTaxYearSettingsAction } from "../actions"

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
]

const selectClass = "h-9 rounded-md border border-input bg-transparent px-3 text-sm"

export function YearSettingsForm({ month, day, timeZone }: { month: number; day: number; timeZone: string }) {
  const [state, action, pending] = useActionState(saveTaxYearSettingsAction, null)

  return (
    <form action={action} className="flex flex-wrap items-end gap-3">
      <div className="space-y-1">
        <Label htmlFor="day">Year starts on</Label>
        <div className="flex gap-2">
          <select id="day" name="day" defaultValue={day} className={selectClass}>
            {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
          <select name="month" defaultValue={month} className={selectClass} aria-label="Start month">
            {MONTHS.map((name, i) => (
              <option key={name} value={i + 1}>
                {name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="timeZone">Time zone for dates</Label>
        <Input id="timeZone" name="timeZone" defaultValue={timeZone} className="w-56" />
      </div>
      <Button type="submit" variant="outline" disabled={pending}>
        {pending ? "Saving..." : "Save"}
      </Button>
      {state?.error && <p className="text-sm text-red-600 w-full">{state.error}</p>}
      {state?.saved && <p className="text-sm text-green-700 w-full">Saved</p>}
    </form>
  )
}
