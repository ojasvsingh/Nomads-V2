const router = require('express').Router()
const { register, login, me, verifyEmail, resendVerification } = require('../controllers/authController')
const authMiddleware = require('../middleware/auth')

router.post('/register', register)
router.post('/login', login)
router.get('/me', authMiddleware, me)
router.post('/verify-email', verifyEmail) // public: the link may be opened logged out
router.post('/resend-verification', authMiddleware, resendVerification)

module.exports = router