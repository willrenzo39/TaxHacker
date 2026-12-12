import { describe, expect, it } from "vitest"
import { attachmentMatchesExtensions, buildSearchCriteria, senderIsListed, parseSenderList } from "./filters"

describe("attachmentMatchesExtensions", () => {
  const exts = [".pdf", ".JPG", "png"]
  it("matches case-insensitively, with or without leading dot", () => {
    expect(attachmentMatchesExtensions("Invoice.PDF", exts)).toBe(true)
    expect(attachmentMatchesExtensions("scan.jpg", exts)).toBe(true)
    expect(attachmentMatchesExtensions("photo.png", exts)).toBe(true)
  })
  it("rejects non-matching or extensionless names", () => {
    expect(attachmentMatchesExtensions("notes.txt", exts)).toBe(false)
    expect(attachmentMatchesExtensions("noext", exts)).toBe(false)
    expect(attachmentMatchesExtensions("", exts)).toBe(false)
  })
})

describe("buildSearchCriteria", () => {
  it("uses nested SINCE on first run when initialSince is set", () => {
    expect(buildSearchCriteria({ initialSince: "2026-06-01" })).toEqual([["SINCE", new Date("2026-06-01")]])
  })
  it("uses incremental UID range when a watermark exists (ignores initialSince)", () => {
    expect(buildSearchCriteria({ initialSince: "2026-06-01", lastProcessedUid: 42 })).toEqual([["UID", "43:*"]])
  })
  it("defaults to ALL (entire mailbox) when initialSince is unset or invalid", () => {
    expect(buildSearchCriteria({})).toEqual([["ALL"]])
    expect(buildSearchCriteria({ initialSince: "not-a-date" })).toEqual([["ALL"]])
  })
})

describe("senderIsListed", () => {
  const list = ["billing@linear.app", "@stripe.com", "vercel.com"]
  it("matches a listed address exactly, any case", () => {
    expect(senderIsListed("Billing@Linear.app", list)).toBe(true)
    expect(senderIsListed("someone@linear.app", list)).toBe(false)
  })
  it("matches a listed domain and its subdomains", () => {
    expect(senderIsListed("receipts@stripe.com", list)).toBe(true)
    expect(senderIsListed("invoice@mail.vercel.com", list)).toBe(true)
    expect(senderIsListed("x@notvercel.com", list)).toBe(false)
    expect(senderIsListed("x@vercel.com.evil.io", list)).toBe(false)
  })
  it("is off with no list or no sender", () => {
    expect(senderIsListed("receipts@stripe.com", [])).toBe(false)
    expect(senderIsListed("receipts@stripe.com", undefined)).toBe(false)
    expect(senderIsListed(undefined, list)).toBe(false)
    expect(senderIsListed("not-an-address", list)).toBe(false)
  })
})

describe("parseSenderList", () => {
  it("splits on commas, trims, and drops empty entries", () => {
    expect(parseSenderList("billing@linear.app, vercel.com,")).toEqual(["billing@linear.app", "vercel.com"])
    expect(parseSenderList(" , ")).toEqual([])
  })
})
