// The auth secret signs sessions and encrypts stored IMAP passwords.
// Refuse to run with a missing, short or well-known value instead of falling back to one.

export const MIN_SECRET_LENGTH = 32

const KNOWN_PLACEHOLDERS = new Set([
  "insecure-self-hosted-secret",
  "please-set-your-key-here",
  "random-secret-key",
])

export function authSecretProblem(secret: string | undefined): string | null {
  if (!secret) return "BETTER_AUTH_SECRET is not set"
  if (KNOWN_PLACEHOLDERS.has(secret)) return "BETTER_AUTH_SECRET is still a placeholder value"
  if (secret.length < MIN_SECRET_LENGTH) {
    return `BETTER_AUTH_SECRET must be at least ${MIN_SECRET_LENGTH} characters`
  }
  return null
}

export function requireAuthSecret(secret: string | undefined = process.env.BETTER_AUTH_SECRET): string {
  const problem = authSecretProblem(secret)
  if (problem) {
    throw new Error(`${problem}. Set a long random value in .env (for example: openssl rand -base64 48).`)
  }
  return secret as string
}
