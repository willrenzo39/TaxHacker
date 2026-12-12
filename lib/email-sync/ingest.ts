import { Prisma } from "@/prisma/client"
import { prisma } from "@/lib/db"
import { decryptSecret } from "@/lib/encryption"
import { ingestUnsortedFile } from "@/lib/uploads"
import { getDirectorySize, getUserUploadsDirectory } from "@/lib/files"
import { updateUser } from "@/models/users"
import { File, User } from "@/prisma/client"
import { renderEmailBodyPdf, bodyPdfFilename } from "./body-pdf"
import { attachmentMatchesExtensions, buildSearchCriteria, senderIsListed } from "./filters"
import { realImapClient } from "./imap-client"
import { analyzeFile, AnalyzeFileOutcome } from "@/lib/analyze-file"
import { autoSaveAnalyzedFile, AutoSaveOutcome } from "@/lib/auto-save"
import { AnalysisSummary, EmailServer, ImapClient, SyncResult } from "./types"

type SyncDeps = {
  client?: ImapClient
  ingest?: (
    user: User,
    input: { buffer: Buffer; filename: string; mimetype: string; metadata?: Record<string, unknown> }
  ) => Promise<File>
  analyze?: (user: User, file: File) => Promise<AnalyzeFileOutcome>
  save?: (user: User, file: File, output: Record<string, unknown>) => Promise<AutoSaveOutcome>
  renderBody?: typeof renderEmailBodyPdf
}

export async function syncServer(server: EmailServer, user: User, deps: SyncDeps = {}): Promise<SyncResult> {
  const client = deps.client ?? realImapClient
  const ingest = deps.ingest ?? ingestUnsortedFile
  const analyze = deps.analyze ?? analyzeFile
  const save = deps.save ?? autoSaveAnalyzedFile
  const renderBody = deps.renderBody ?? renderEmailBodyPdf

  let password: string
  try {
    password = decryptSecret(server.password)
  } catch {
    return {
      serverId: server.id,
      processed: 0,
      lastProcessedUid: server.lastProcessedUid,
      status: "error",
      errorMessage:
        "Stored password could not be decrypted — please re-enter it (this happens if BETTER_AUTH_SECRET changed).",
    }
  }

  try {
    const messages = await client.fetchMessages(
      {
        user: server.username,
        password,
        host: server.host,
        port: server.port,
        tls: server.useSSL,
      },
      buildSearchCriteria(server)
    )

    let processed = 0
    let fromBody = 0
    const ingested: File[] = []
    const watermark = server.lastProcessedUid ?? 0
    let maxUid = watermark

    for (const message of [...messages].sort((a, b) => a.uid - b.uid)) {
      // Defend against the IMAP `UID n:*` quirk: `*` matches the highest existing UID,
      // so `(last+1):*` can re-return the watermark message when there is no newer mail.
      if (message.uid <= watermark) continue
      const emailMetadata = {
        emailServer: server.id,
        messageId: message.messageId,
        emailSubject: message.subject,
        emailFrom: message.from,
        emailDate: message.date?.toISOString(),
      }
      let fromAttachments = 0
      for (const attachment of message.attachments) {
        if (!attachmentMatchesExtensions(attachment.filename, server.allowedExtensions)) continue
        const file = await ingest(user, {
          buffer: attachment.content,
          filename: attachment.filename,
          mimetype: attachment.contentType,
          metadata: { source: "email", ...emailMetadata },
        })
        ingested.push(file)
        processed++
        fromAttachments++
      }
      // A listed sender's receipt that sits in the body: only when the email gave no attachment.
      const bodyText = message.text?.trim()
      if (fromAttachments === 0 && bodyText && senderIsListed(message.fromAddress, server.bodyReceiptSenders)) {
        const buffer = await renderBody({ subject: message.subject, from: message.from, date: message.date, text: bodyText })
        const file = await ingest(user, {
          buffer,
          filename: bodyPdfFilename(message.subject),
          mimetype: "application/pdf",
          metadata: { source: "email-body", ...emailMetadata },
        })
        ingested.push(file)
        processed++
        fromBody++
      }
      if (message.uid > maxUid) maxUid = message.uid
    }

    const analysis = server.autoAnalyze ? await analyzeIngested(ingested, user, server, analyze, save) : undefined

    return {
      serverId: server.id,
      processed,
      ...(fromBody ? { fromBody } : {}),
      lastProcessedUid: maxUid,
      status: "connected",
      ...(analysis ? { analysis } : {}),
    }
  } catch (error) {
    return {
      serverId: server.id,
      processed: 0,
      lastProcessedUid: server.lastProcessedUid,
      status: "error",
      errorMessage: error instanceof Error ? error.message : String(error),
    }
  }
}

// Read newly ingested files with the AI. A failure leaves the file in Unsorted for a manual
// Analyze, and never fails the sync. Stops early on a rate limit or an empty scan balance.
// With autoSave on, a complete, new read is saved as an expense; anything else stays in Unsorted.
async function analyzeIngested(
  files: File[],
  user: User,
  server: EmailServer,
  analyze: (user: User, file: File) => Promise<AnalyzeFileOutcome>,
  save: (user: User, file: File, output: Record<string, unknown>) => Promise<AutoSaveOutcome>
): Promise<AnalysisSummary> {
  const summary: AnalysisSummary = { analyzed: 0, failed: 0, skipped: 0, tokensUsed: 0, saved: 0, kept: 0 }
  // analyzeFile charges the database balance, not this object, so track it locally between files.
  let current = user
  for (let i = 0; i < files.length; i++) {
    const file = files[i]
    let outcome: AnalyzeFileOutcome
    try {
      outcome = await analyze(current, file)
    } catch (error) {
      outcome = {
        ok: false,
        reason: "analysis_failed",
        error: error instanceof Error ? error.message : String(error),
        rateLimited: false,
      }
    }
    if (outcome.ok) {
      summary.analyzed++
      summary.tokensUsed += outcome.data.tokensUsed
      if (outcome.data.tokensUsed > 0) current = { ...current, aiBalance: current.aiBalance - 1 }
      console.log(`[email-sync] ${server.id}: read ${file.filename} (${outcome.data.tokensUsed} tokens)`)
      if (server.autoSave) await saveRead(file, outcome.data.output)
      continue
    }
    summary.failed++
    console.error(`[email-sync] ${server.id}: could not read ${file.filename}: ${outcome.error}`)
    const stop = outcome.rateLimited || outcome.reason === "ai_balance_exhausted" || outcome.reason === "subscription_expired"
    if (stop) {
      summary.skipped = files.length - i - 1
      break
    }
  }
  return summary

  async function saveRead(file: File, output: Record<string, unknown>) {
    try {
      const saved = await save(current, file, output)
      if (saved.saved) {
        summary.saved++
        console.log(`[email-sync] ${server.id}: saved ${file.filename} as an expense`)
      } else {
        summary.kept++
        const detail = saved.detail ? ` (${saved.detail})` : ""
        console.log(`[email-sync] ${server.id}: left ${file.filename} in Unsorted: ${saved.kept}${detail}`)
      }
    } catch (error) {
      summary.kept++
      console.error(`[email-sync] ${server.id}: could not save ${file.filename}: ${error instanceof Error ? error.message : error}`)
    }
  }
}

async function applyResult(userId: string, result: SyncResult) {
  // Lock the row and re-read the CURRENT data inside the transaction so a concurrent sync
  // (the hourly cron container vs. a manual "Sync Now" in the web app) can't clobber the
  // other's watermark/status with a stale read-modify-write.
  await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ data: Record<string, unknown> }[]>`
      SELECT data FROM app_data WHERE user_id = ${userId}::uuid AND app = 'email' FOR UPDATE
    `
    if (!locked.length) return
    const data = locked[0].data as Record<string, unknown>
    const now = new Date().toISOString()
    data.servers = ((data.servers as EmailServer[]) || []).map((s) =>
      s.id === result.serverId
        ? {
            ...s,
            status: result.status,
            errorMessage: result.errorMessage ?? null,
            lastSyncedAt: now,
            lastProcessedUid: result.lastProcessedUid ?? s.lastProcessedUid,
          }
        : s
    )
    await tx.appData.update({ where: { userId_app: { userId, app: "email" } }, data: { data: data as Prisma.InputJsonValue } })
  })
}

// Per-server throttle: when the cron runs, skip a server whose last sync is more recent
// than its configured interval. Manual "Sync Now" passes respectInterval=false to bypass.
function isThrottled(server: EmailServer): boolean {
  if (!server.lastSyncedAt) return false
  const intervalMinutes = server.syncInterval ?? 60
  const elapsedMinutes = (Date.now() - new Date(server.lastSyncedAt).getTime()) / 60_000
  return elapsedMinutes < intervalMinutes
}

export async function runEmailSync(
  scope: { userId?: string; serverId?: string; respectInterval?: boolean } = {}
): Promise<SyncResult[]> {
  const rows = await prisma.appData.findMany({
    where: { app: "email", ...(scope.userId ? { userId: scope.userId } : {}) },
    include: { user: true },
  })

  const results: SyncResult[] = []
  for (const row of rows) {
    const data = row.data as Record<string, unknown>
    const servers: EmailServer[] = ((data?.servers as EmailServer[]) || []).filter(
      (s) => s.isActive && (!scope.serverId || s.id === scope.serverId)
    )
    for (const server of servers) {
      if (scope.respectInterval && isThrottled(server)) continue
      const result = await syncServer(server, row.user)
      await applyResult(row.userId, result)
      if (result.processed > 0) {
        await updateUser(row.userId, { storageUsed: await getDirectorySize(getUserUploadsDirectory(row.user)) })
      }
      results.push(result)
    }
  }
  return results
}
