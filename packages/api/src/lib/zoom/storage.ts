import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { AWS_BUCKET_NAME, s3Client } from "../s3";

const MULTIPART_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MiB minimum-safe S3 part size

export function buildZoomRecordingStorageKey(
  meetingId: string,
  zoomRecordingId: string,
  fileType: string,
): string {
  const safeExt = fileType.toLowerCase().replace(/[^a-z0-9]/g, "") || "mp4";
  const safeRec = zoomRecordingId.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `zoom-recordings/${meetingId}/${safeRec}.${safeExt}`;
}

export function inferContentType(fileType: string): string {
  switch (fileType.toUpperCase()) {
    case "MP4":
      return "video/mp4";
    case "M4A":
      return "audio/mp4";
    case "VTT":
    case "TRANSCRIPT":
      return "text/vtt; charset=utf-8";
    case "CHAT":
      return "text/plain; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}

/**
 * Streams a Web ReadableStream directly to S3 via multipart upload so large
 * Zoom MP4 recordings are never buffered entirely in RAM.
 */
export async function streamToS3Multipart(params: {
  key: string;
  contentType: string;
  body: ReadableStream<Uint8Array>;
}): Promise<{ storageKey: string; totalBytes: number }> {
  const createRes = await s3Client.send(
    new CreateMultipartUploadCommand({
      Bucket: AWS_BUCKET_NAME,
      Key: params.key,
      ContentType: params.contentType,
    }),
  );

  const uploadId = createRes.UploadId;
  if (!uploadId) {
    throw new Error("Failed to initiate S3 multipart upload");
  }

  const reader = params.body.getReader();
  const completedParts: Array<{ ETag: string; PartNumber: number }> = [];
  let partNumber = 1;
  let buffered: Uint8Array[] = [];
  let bufferedLength = 0;
  let totalBytes = 0;

  const flushChunk = async (chunk: Buffer) => {
    const res = await s3Client.send(
      new UploadPartCommand({
        Bucket: AWS_BUCKET_NAME,
        Key: params.key,
        UploadId: uploadId,
        PartNumber: partNumber,
        Body: chunk,
      }),
    );
    if (!res.ETag) {
      throw new Error(`Missing ETag for S3 part ${partNumber}`);
    }
    completedParts.push({ ETag: res.ETag, PartNumber: partNumber });
    partNumber += 1;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      buffered.push(value);
      bufferedLength += value.byteLength;
      totalBytes += value.byteLength;

      while (bufferedLength >= MULTIPART_CHUNK_BYTES) {
        const combined = Buffer.concat(buffered);
        const part = combined.subarray(0, MULTIPART_CHUNK_BYTES);
        const remainder = combined.subarray(MULTIPART_CHUNK_BYTES);
        await flushChunk(part);
        buffered = remainder.byteLength > 0 ? [remainder] : [];
        bufferedLength = remainder.byteLength;
      }
    }

    if (bufferedLength > 0 || completedParts.length === 0) {
      await flushChunk(Buffer.concat(buffered));
    }

    await s3Client.send(
      new CompleteMultipartUploadCommand({
        Bucket: AWS_BUCKET_NAME,
        Key: params.key,
        UploadId: uploadId,
        MultipartUpload: { Parts: completedParts },
      }),
    );

    return { storageKey: params.key, totalBytes };
  } catch (err) {
    await s3Client
      .send(
        new AbortMultipartUploadCommand({
          Bucket: AWS_BUCKET_NAME,
          Key: params.key,
          UploadId: uploadId,
        }),
      )
      .catch(() => undefined);
    throw err;
  } finally {
    reader.releaseLock();
  }
}

export async function getRecordingSignedUrl(
  storageKey: string,
  expiresInSeconds = 3600,
): Promise<string> {
  return getSignedUrl(
    s3Client,
    new GetObjectCommand({
      Bucket: AWS_BUCKET_NAME,
      Key: storageKey,
    }),
    { expiresIn: expiresInSeconds },
  );
}

export async function deleteStoredRecordingObject(
  storageKey: string,
): Promise<void> {
  await s3Client.send(
    new DeleteObjectCommand({
      Bucket: AWS_BUCKET_NAME,
      Key: storageKey,
    }),
  );
}
