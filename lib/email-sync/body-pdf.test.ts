import { describe, expect, it } from "vitest"
import { bodyPdfFilename, cleanBodyText, keepDrawableText, renderEmailBodyPdf } from "./body-pdf"

describe("renderEmailBodyPdf", () => {
  it("turns an email body into a PDF", async () => {
    const pdf = await renderEmailBodyPdf({
      subject: "Your receipt from Linear #1234",
      from: "Linear <billing@linear.app>",
      date: new Date("2026-11-03T04:00:00.000Z"),
      text: "Amount paid $12.34 USD\nDate paid Nov 3, 2026 \u{1F389}",
    })
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-")
    expect(pdf.length).toBeGreaterThan(500)
  })
})

describe("cleanBodyText", () => {
  it("drops emoji, control characters and long runs of blank lines", () => {
    expect(cleanBodyText("Paid \u{1F389}\r\n\n\n\nTotal\u0007 $5")).toBe("Paid \n\nTotal $5")
  })
})

describe("bodyPdfFilename", () => {
  it("names the file after the subject", () => {
    expect(bodyPdfFilename("Your receipt from Linear #1234")).toBe("your-receipt-from-linear-1234.pdf")
    expect(bodyPdfFilename("")).toBe("email-receipt.pdf")
    expect(bodyPdfFilename(undefined)).toBe("email-receipt.pdf")
  })
})

describe("keepDrawableText", () => {
  it("keeps Latin, Greek, Cyrillic and currency signs with Inter, and swaps other scripts for ?", () => {
    expect(keepDrawableText("café €12 — Привет Ελλάδα ₹100 ¥5", "Inter")).toBe("café €12 — Привет Ελλάδα ₹100 ¥5")
    expect(keepDrawableText("日本語 한국어 العربية", "Inter")).toBe("??? ??? ???????")
  })

  it("keeps only Western European characters with Helvetica", () => {
    expect(keepDrawableText("café €12 — “ok”", "Helvetica")).toBe("café €12 — “ok”")
    expect(keepDrawableText("Привет ₹", "Helvetica")).toBe("?????? ?")
  })
})
