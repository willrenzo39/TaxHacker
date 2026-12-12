import { describe, expect, it, vi } from "vitest"
import { getExchangeRate, rateDateFor } from "./rates"

describe("rateDateFor", () => {
  const now = new Date("2026-12-12T02:00:00.000Z")

  it("asks for the receipt's own calendar date", () => {
    expect(rateDateFor(new Date("2026-11-03T00:00:00.000Z"), now)).toBe("2026-11-03")
  })

  it("asks for yesterday when the receipt is dated today or later", () => {
    expect(rateDateFor(new Date("2026-12-12T00:00:00.000Z"), now)).toBe("2026-12-11")
    expect(rateDateFor(new Date("2026-12-20T00:00:00.000Z"), now)).toBe("2026-12-11")
  })
})

describe("getExchangeRate", () => {
  it("tries the next provider when one fails and reports which one answered", async () => {
    const first = vi.fn(async () => null)
    const second = vi.fn(async () => 1.52)
    const result = await getExchangeRate("USD", "AUD", new Date("2025-03-04T00:00:00.000Z"), [
      { name: "first", fetch: first },
      { name: "second", fetch: second },
    ])
    expect(first).toHaveBeenCalledWith("USD", "AUD", "2025-03-04")
    expect(result).toEqual({ rate: 1.52, source: "second", date: "2025-03-04", cached: false })
  })

  it("returns null when every provider fails", async () => {
    const result = await getExchangeRate("USD", "AUD", new Date("2025-03-05T00:00:00.000Z"), [
      { name: "only", fetch: vi.fn(async () => null) },
    ])
    expect(result).toBeNull()
  })

  it("answers a repeat question from the cache", async () => {
    const fetchRate = vi.fn(async () => 0.61)
    const providers = [{ name: "p", fetch: fetchRate }]
    await getExchangeRate("AUD", "USD", new Date("2025-03-06T00:00:00.000Z"), providers)
    const again = await getExchangeRate("AUD", "USD", new Date("2025-03-06T00:00:00.000Z"), providers)
    expect(fetchRate).toHaveBeenCalledTimes(1)
    expect(again).toEqual({ rate: 0.61, source: "p", date: "2025-03-06", cached: true })
  })
})
