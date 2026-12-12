import { AnalysisResult } from "@/ai/analyze"
import { ActionState } from "@/lib/actions"
import { analyzeFile } from "@/lib/analyze-file"
import { getSession } from "@/lib/auth"
import { getFileById } from "@/models/files"
import { getUserById } from "@/models/users"
import { NextRequest, NextResponse } from "next/server"

export async function POST(request: NextRequest) {
  const session = await getSession()
  if (!session || !session.user) {
    return NextResponse.json<ActionState<AnalysisResult>>(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    )
  }

  const user = await getUserById(session.user.id)
  if (!user) {
    return NextResponse.json<ActionState<AnalysisResult>>(
      { success: false, error: "User not found" },
      { status: 404 }
    )
  }

  let fileId: unknown
  try {
    const body = await request.json()
    fileId = body?.fileId
  } catch {
    return NextResponse.json<ActionState<AnalysisResult>>(
      { success: false, error: "Invalid request body" },
      { status: 400 }
    )
  }

  if (typeof fileId !== "string" || fileId.length === 0) {
    return NextResponse.json<ActionState<AnalysisResult>>(
      { success: false, error: "fileId is required" },
      { status: 400 }
    )
  }

  const file = await getFileById(fileId, user.id)
  if (!file) {
    return NextResponse.json<ActionState<AnalysisResult>>(
      { success: false, error: "File not found or does not belong to the user" },
      { status: 404 }
    )
  }

  const outcome = await analyzeFile(user, file)

  if (outcome.ok) {
    return NextResponse.json<ActionState<AnalysisResult>>({ success: true, data: outcome.data }, { status: 200 })
  }

  const status =
    outcome.reason === "ai_balance_exhausted" || outcome.reason === "subscription_expired"
      ? 402
      : outcome.reason === "attachments_failed"
        ? 500
        : outcome.rateLimited
          ? 429
          : 200

  return NextResponse.json<ActionState<AnalysisResult>>({ success: false, error: outcome.error }, { status })
}
