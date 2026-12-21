const router = require('express').Router()
const { createTrip, importTrip, getTrips, getTrip, updateTrip, deleteTrip } = require('../controllers/tripController')
const { createShare, regenerateShare, stopShare } = require('../controllers/shareController')
const authMiddleware = require('../middleware/auth')

//user must be logged in to use any routes
router.use(authMiddleware)

router.post('/', createTrip)
router.post('/import', importTrip)
router.get('/', getTrips)
router.get('/:id', getTrip)
router.put('/:id', updateTrip)
router.delete('/:id', deleteTrip)

// Share links (owner only)
router.post('/:id/share', createShare)
router.post('/:id/share/regenerate', regenerateShare)
router.delete('/:id/share', stopShare)

module.exports = router
