const router = require('express').Router()
const { getSharedTrip } = require('../controllers/shareController')

// Public: no login. GET /api/share/:token -> the shared trip (or the same 404
// for an unknown token, a turned-off link, or a private trip).
router.get('/:token', getSharedTrip)

module.exports = router
