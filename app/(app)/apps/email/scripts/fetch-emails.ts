#!/usr/bin/env npx tsx
import { runEmailSync } from "@/lib/email-sync/ingest"
import { prisma } from "@/lib/db"

async function main() {
  console.log(`🚀 Starting email sync at ${new Date().toISOString()}`)
  // Cron run: honor each server's syncInterval (manual "Sync Now" bypasses it).
  const results = await runEmailSync({ respectInterval: true })
  const total = results.reduce((acc, r) => acc + r.processed, 0)
  const errored = results.filter((r) => r.status === "error")
  console.log(`✅ Email sync complete. Servers: ${results.length}, attachments: ${total}, errors: ${errored.length}`)
  for (const e of errored) console.error(`   ❌ ${e.serverId}: ${e.errorMessage}`)
  for (const r of results) {
    if (r.fromBody) console.log(`   ✉️  ${r.serverId}: receipts taken from the email body ${r.fromBody}`)
  }
  for (const r of results) {
    if (!r.analysis) continue
    const a = r.analysis
    console.log(
      `   🤖 ${r.serverId}: read ${a.analyzed}, failed ${a.failed}, left for later ${a.skipped}, tokens ${a.tokensUsed}`
    )
    if (a.saved || a.kept) console.log(`   💾 ${r.serverId}: saved as expenses ${a.saved}, left in Unsorted ${a.kept}`)
  }
}

main()
  .catch((error) => {
    console.error("💥 Fatal error during email sync:", error)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })

export { runEmailSync as fetchEmails }
