import { describe, expect, it } from "vitest"
import { authSecretProblem, requireAuthSecret } from "./secret"

const GOOD = "a-long-random-secret-value-for-tests-0123456789"

describe("auth secret", () => {
  it("rejects a missing secret", () => {
    expect(authSecretProblem(undefined)).toMatch(/not set/)
    expect(authSecretProblem("")).toMatch(/not set/)
  })

  it("rejects the old built-in fallbacks and the .env.example value", () => {
    for (const value of ["insecure-self-hosted-secret", "please-set-your-key-here", "random-secret-key"]) {
      expect(authSecretProblem(value)).toMatch(/placeholder/)
    }
  })

  it("rejects a short secret", () => {
    expect(authSecretProblem("short-but-not-placeholder")).toMatch(/at least 32/)
  })

  it("accepts a long random secret", () => {
    expect(authSecretProblem(GOOD)).toBeNull()
    expect(requireAuthSecret(GOOD)).toBe(GOOD)
  })

  it("throws with a fix hint", () => {
    expect(() => requireAuthSecret(undefined)).toThrow(/openssl rand/)
  })
})
