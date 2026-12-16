// Upload and processing limits. Every limit is an env setting with a safe default.
const num = (k, d) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && v > 0 ? v : d;
};
const MB = 1024 * 1024;

export const uploadLimits = () => ({
  maxFileBytes: num("SAATHI_UPLOAD_MAX_FILE_MB", 10) * MB,
  maxFiles: num("SAATHI_UPLOAD_MAX_FILES", 10),
  maxRequestBytes: num("SAATHI_UPLOAD_MAX_REQUEST_MB", 25) * MB,
  dailyFiles: num("SAATHI_UPLOAD_DAILY_FILES", 30),
  maxPages: num("SAATHI_MAX_PAGES_PER_FILE", 30),
  maxChunks: num("SAATHI_MAX_CHUNKS_PER_DOCUMENT", 200),
  // Extraction runs one or two documents at a time, whatever INGESTION_CONCURRENCY says.
  concurrency: Math.min(2, Math.max(1, num("INGESTION_CONCURRENCY", 2))),
  // PDFs open inline in the app's own viewer; everything else is always a download.
  inlinePdf: process.env.SAATHI_INLINE_PDF !== "0",
});

export const mbLabel = (bytes) => `${Math.round(bytes / MB)} MB`;
