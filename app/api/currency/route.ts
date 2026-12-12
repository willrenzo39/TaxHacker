import { getSession } from "@/lib/auth"
import { getExchangeRate } from "@/lib/currency/rates"
import { NextRequest, NextResponse } from "next/server"

export async function GET(request: NextRequest) {
  const session = await getSession()
  if (!session || !session.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  try {
    const searchParams = request.nextUrl.searchParams
    const fromCurrency = searchParams.get("from")
    const toCurrency = searchParams.get("to")
    const dateParam = searchParams.get("date")

    if (!fromCurrency || !toCurrency || !dateParam) {
      return NextResponse.json({ error: "Missing required parameters: from, to, date" }, { status: 400 })
    }

    // The form sends yyyy-MM-dd; read it as that calendar day
    const date = /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? new Date(`${dateParam}T00:00:00.000Z`) : new Date(dateParam)

    if (isNaN(date.getTime())) {
      return NextResponse.json({ error: "Invalid date format" }, { status: 400 })
    }

    const result = await getExchangeRate(fromCurrency, toCurrency, date)

    if (!result) {
      console.error(`No currency rate found for ${fromCurrency}->${toCurrency} on ${dateParam}`)
      return NextResponse.json(
        { error: `Currency rate not found for ${fromCurrency} to ${toCurrency} on ${dateParam}` },
        { status: 404 }
      )
    }

    if (result.cached) {
      return NextResponse.json({ rate: result.rate, cached: true })
    }
    return NextResponse.json({ rate: result.rate, source: result.source, cached: false })
  } catch (error) {
    console.error("Currency API error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
