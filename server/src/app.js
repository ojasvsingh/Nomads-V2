// The Express app, without starting a server: index.js listens locally, and
// a Lambda handler can wrap this same app.
const config = require('./config') // checks required settings first
const express = require('express')
const cors = require('cors')
const authRoutes = require('./routes/auth')
const memoryRoutes = require('./routes/memories')
const tripRoutes = require('./routes/trips')
const mapRoutes = require('./routes/map')
const exploreRoutes = require('./routes/explore')
const uploadRoutes = require('./routes/upload')
const placesRoutes = require('./routes/places')
const shareRoutes = require('./routes/share')

const app = express()
if (config.TRUST_PROXY !== null) app.set('trust proxy', config.TRUST_PROXY)

app.use(cors({ origin: config.CLIENT_ORIGINS, credentials: true }))
app.use(express.json({ limit: '100kb' }))

app.get('/api/health', (req, res) => res.json({ status: 'ok' }))
app.use('/api/auth', authRoutes)
app.use('/api/memories', memoryRoutes)
app.use('/api/trips', tripRoutes)
app.use('/api/map', mapRoutes)
app.use('/api/explore', exploreRoutes)
app.use('/api/upload', uploadRoutes)
app.use('/api/places', placesRoutes)
app.use('/api/share', shareRoutes) // public: no login

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }))

// Last stop for any error: always JSON, never internal details. The full
// error is logged on the server only.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err)
  if (err?.type === 'entity.parse.failed')
    return res.status(400).json({ error: "The request couldn't be read. Please try again." })
  if (err?.type === 'entity.too.large')
    return res.status(413).json({ error: 'That request is too large.' })
  const status = Number(err?.status || err?.statusCode)
  if (status >= 400 && status < 500)
    return res.status(status).json({ error: 'The request was invalid.' })
  console.error('Unhandled error:', err)
  res.status(500).json({ error: 'Something went wrong on our side. Please try again.' })
})

module.exports = app
