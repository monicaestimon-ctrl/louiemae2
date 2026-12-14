/* global AbortSignal */
/** Convex's answer when the deployed backend does not have a function the client calls yet. */
export const missingServerFunction = (error: unknown) =>
  /Could not find public function/i.test(String((error as { message?: unknown } | null)?.message ?? error));

export type StudioPhotoServer = {
  /** holmSync.uploadStudioPhoto: stores and records the photo in one call. */
  store: (args: { bytes: ArrayBuffer; type: string }) => Promise<{ url: string }>;
  /** holmSync.inspoUploadUrl and holmSync.inspoUrl: the older path, never recorded. */
  uploadUrl: () => Promise<string>;
  urlOf: (args: { fileId: string }) => Promise<string | null>;
};

/**
 * Sends a Studio room photo to account storage and returns its public URL. The server stores and
 * records it, so it can later clear a photo no saved collage uses. A server from before that action
 * (Vercel ships before Convex) gets the old upload-URL path instead, which is never recorded and so
 * never cleared. Any other error is passed on.
 */
export async function uploadStudioPhoto(blob: Blob, server: StudioPhotoServer, signal: AbortSignal) {
  try {
    const stored = await server.store({ bytes: await blob.arrayBuffer(), type: blob.type });
    if (signal.aborted) throw new Error('Replaced');
    return stored.url;
  } catch (error) {
    if (!missingServerFunction(error)) throw error;
  }
  const response = await fetch(await server.uploadUrl(), {
    method: 'POST',
    headers: { 'Content-Type': blob.type },
    body: blob,
    signal,
  });
  if (!response.ok) throw new Error('Photo upload failed');
  const { storageId } = await response.json();
  if (signal.aborted) throw new Error('Replaced');
  // The server answers null when it refuses the file.
  const url = await server.urlOf({ fileId: storageId });
  if (!url) throw new Error('Photo refused');
  return url;
}
