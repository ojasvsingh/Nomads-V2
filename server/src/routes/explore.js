const router = require('express').Router()
const {
  listConversations, getConversation, deleteConversation, sendMessage, savePlan
} = require('../controllers/exploreController')
const authMiddleware = require('../middleware/auth')

router.use(authMiddleware)

router.get('/conversations', listConversations)
router.get('/conversations/:id', getConversation)
router.delete('/conversations/:id', deleteConversation)
router.post('/messages', sendMessage)
router.post('/plans/save', savePlan)

module.exports = router
