import { fileToNumberArray } from "@/services/documentation-service";
import { addMessageAttachment } from "@/services/messaging-service";

import { ATTACHMENT_MAX_BYTES } from "./messaging-format";

export type FileProblem = "tooLarge" | "empty";

export function fileProblem(file: File): FileProblem | null {
  if (file.size === 0) return "empty";
  if (file.size > ATTACHMENT_MAX_BYTES) return "tooLarge";
  return null;
}

/** Adds each file to the sent message; returns the names that failed (the message itself is sent). */
export async function uploadMessageFiles(messageId: number, files: File[]): Promise<string[]> {
  const failed: string[] = [];
  for (const file of files) {
    try {
      await addMessageAttachment({
        messageId,
        fileName: file.name,
        mimeType: file.type || "application/octet-stream",
        fileBytes: await fileToNumberArray(file),
      });
    } catch {
      failed.push(file.name);
    }
  }
  return failed;
}
