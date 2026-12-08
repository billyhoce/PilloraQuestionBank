// The review page of job `jobId`, opened on paper `key` when given, and on its topic step when
// `topics` is set.
export const reviewUrl = (jobId, key, topics = false) =>
  `/admin/import/jobs/${jobId}/review${key ? `?paper=${encodeURIComponent(key)}${topics ? '&step=topics' : ''}` : ''}`
