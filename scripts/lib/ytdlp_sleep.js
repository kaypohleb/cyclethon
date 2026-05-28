/**
 * Shared delay between yt-dlp runs that hit YouTube (metadata, formats, etc.).
 * Skipped before the first such call in the process; not used for `yt-dlp --version`.
 */
export const YTDLP_REQUEST_GAP_MS = 5_000;

export function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let ytdlpYoutubeRequestCount = 0;

/**
 * Run an async yt-dlp invocation (metadata, --get-url, thumbnails, etc.) with throttling:
 * waits {@link YTDLP_REQUEST_GAP_MS} before each call after the first in this Node process.
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function runYtdlpYoutubeRequest(fn) {
  if (ytdlpYoutubeRequestCount > 0) await sleepMs(YTDLP_REQUEST_GAP_MS);
  ytdlpYoutubeRequestCount++;
  return fn();
}