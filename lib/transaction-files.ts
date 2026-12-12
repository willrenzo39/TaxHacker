import { getTransactionFileUploadPath, getUserUploadsDirectory, safePathJoin } from "@/lib/files"
import { updateFile } from "@/models/files"
import { updateTransactionFiles } from "@/models/transactions"
import { File, Transaction, User } from "@/prisma/client"
import { mkdir, rename } from "fs/promises"
import path from "path"

// Moves an unsorted file under its new transaction, marks it reviewed and links the two.
// Shared by the manual save in Unsorted and by the email auto-save.
export async function moveUnsortedFileToTransaction(user: User, file: File, transaction: Transaction): Promise<void> {
  const userUploadsDirectory = getUserUploadsDirectory(user)
  const originalFileName = path.basename(file.path)
  const newRelativeFilePath = getTransactionFileUploadPath(file.id, originalFileName, transaction)

  const oldFullFilePath = safePathJoin(userUploadsDirectory, file.path)
  const newFullFilePath = safePathJoin(userUploadsDirectory, newRelativeFilePath)
  await mkdir(path.dirname(newFullFilePath), { recursive: true })
  await rename(path.resolve(oldFullFilePath), path.resolve(newFullFilePath))

  await updateFile(file.id, user.id, {
    path: newRelativeFilePath,
    isReviewed: true,
  })

  await updateTransactionFiles(transaction.id, user.id, [file.id])
}
