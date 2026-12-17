import API from './client'

// Asks our server for `count` (1-10) upload permissions. Each is
// { filename, url, fields, viewUrl }: the photo itself goes straight to S3
// (see utils/photoUpload.js), never through our server.
export const requestUploadPermissions = (count) => API.post('/upload', { count })
