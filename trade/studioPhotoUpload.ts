/* global AbortSignal */
/** Where the Studio photo route lives: the deployment's .convex.site host, beside its HTTP routes. */
export const studioPhotoEndpoint = (convexUrl: string) =>
  `${convexUrl.replace(/\/+$/, '').replace('.convex.cloud', '.convex.site')}/holm/studio-photo`;

/** A refusal the route explained ({ code, error }); `code` is e.g. RATE_LIMITED or UNAUTHENTICATED. */
export class StudioPhotoError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'StudioPhotoError';
  }
}

export type StudioPhotoServer = {
  /** POST /holm/studio-photo on the deployment's .convex.site host. */
  endpoint: string;
  /** The Convex Auth JWT, read when the upload starts. */
  token: () => string | null | undefined;
  /** holmSync.inspoUploadUrl and holmSync.inspoUrl: the older path, never recorded. */
  uploadUrl: () => Promise<string>;
  urlOf: (args: { fileId: string }) => Promise<string | null>;
};

const replaced = () => new Error('Replaced');

/**
 * Sends a Studio room photo to account storage and returns its public URL. The route stores and
 * records it, so the server can later clear a photo no saved collage uses.
 *
 * A server from before that route (Vercel ships before Convex) gets the old upload-URL path instead,
 * whose files are never recorded and so never cleared. Its 404 is the signal; cross-origin the
 * browser cannot read that 404 (the preflight fails without CORS headers), so a request that got no
 * response at all falls back too. Any answer from the route itself, including a refusal, is final.
 */
export async function uploadStudioPhoto(blob: Blob, server: StudioPhotoServer, signal: AbortSignal) {
  const token = server.token();
  let response: Response | null = null;
  try {
    response = await fetch(server.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': blob.type, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: blob,
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
  }
  if (response && response.status !== 404) {
    const body = await response.json().catch(() => null);
    if (signal.aborted) throw replaced();
    if (response.ok && typeof body?.url === 'string') return body.url as string;
    throw new StudioPhotoError(
      typeof body?.code === 'string' ? body.code : 'UNAVAILABLE',
      typeof body?.error === 'string' ? body.error : 'Photo upload failed'
    );
  }
  if (signal.aborted) throw replaced();
  const legacy = await fetch(await server.uploadUrl(), {
    method: 'POST',
    headers: { 'Content-Type': blob.type },
    body: blob,
    signal,
  });
  if (!legacy.ok) throw new Error('Photo upload failed');
  const { storageId } = await legacy.json();
  if (signal.aborted) throw replaced();
  // The server answers null when it refuses the file.
  const url = await server.urlOf({ fileId: storageId });
  if (!url) throw new Error('Photo refused');
  return url;
}
