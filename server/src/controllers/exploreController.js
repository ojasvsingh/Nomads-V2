const Anthropic = require('@anthropic-ai/sdk')
const prisma = require('../lib/prisma')
const { consumeAll, refundAll, sendTooMany, userKey, ALL } = require('../lib/limits')

const MESSAGE_MAX = 1000        // characters in one message
const CONVERSATION_MAX = 40     // messages (yours and Claude's) in one chat
const HISTORY_MAX = 30          // messages sent to Anthropic, the new one included
const TITLE_MAX = 60            // characters of the first message used as the title

const MODEL = 'claude-haiku-4-5-20251001'

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })

const NOT_FOUND = { error: 'Chat not found' }
const FULL = {
  error: `This chat has reached its limit of ${CONVERSATION_MAX} messages. Start a new chat to keep planning.`,
  code: 'CONVERSATION_FULL'
}

// A positive whole-number id from the URL or body, or null.
const parseId = (v) => {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

// The text of a message's content blocks, for display.
const textOf = (content) => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n\n')
}

const forDisplay = (m) => ({ id: m.id, role: m.role, text: textOf(m.content), createdAt: m.createdAt })

// Stored blocks as Anthropic expects them back. Text blocks are sent as plain
// { type, text } (stored copies may carry response-only fields such as
// citations: null); any other block is passed back unchanged.
const toParam = (m) => ({
  role: m.role,
  content: Array.isArray(m.content)
    ? m.content.map((b) => (b?.type === 'text' ? { type: 'text', text: b.text } : b))
    : m.content
})

// "Tuesday, 29 December 2026" (UTC).
const todayText = (now = new Date()) =>
  now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

const systemPromptFor = (visitedNames, now) => `You are a travel planning assistant for Nomads, a personal travel journal app.
The user has already visited: ${visitedNames.length ? visitedNames.join(', ') : 'no countries yet'}.
When suggesting destinations, prefer places they haven't visited, but you can suggest revisiting somewhere if it's a great fit for their request.
Give a clear, structured trip plan: suggested countries/cities, rough duration, estimated budget, and a few highlights for each.
Today's date is ${todayText(now)}.`

// The first TITLE_MAX characters, on one line. Array.from keeps emoji whole.
const titleFrom = (message) => Array.from(message.replace(/\s+/g, ' ').trim()).slice(0, TITLE_MAX).join('').trim()

class ChatGone extends Error {}
class ChatFull extends Error {}

// GET /api/explore/conversations
exports.listConversations = async (req, res) => {
  try {
    const conversations = await prisma.exploreConversation.findMany({
      where: { userId: req.user.id },
      select: { id: true, title: true, updatedAt: true },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }]
    })
    res.json(conversations)
  } catch (err) {
    console.error('listConversations error:', err)
    res.status(500).json({ error: 'Server error' })
  }
}

// GET /api/explore/conversations/:id
exports.getConversation = async (req, res) => {
  const id = parseId(req.params.id)
  if (!id) return res.status(404).json(NOT_FOUND)
  try {
    const conversation = await prisma.exploreConversation.findFirst({
      where: { id, userId: req.user.id },
      select: {
        id: true, title: true, createdAt: true, updatedAt: true,
        messages: { orderBy: { id: 'asc' }, select: { id: true, role: true, content: true, createdAt: true } }
      }
    })
    if (!conversation) return res.status(404).json(NOT_FOUND)
    res.json({ ...conversation, messages: conversation.messages.map(forDisplay) })
  } catch (err) {
    console.error('getConversation error:', err)
    res.status(500).json({ error: 'Server error' })
  }
}

// DELETE /api/explore/conversations/:id  (its messages go with it)
exports.deleteConversation = async (req, res) => {
  const id = parseId(req.params.id)
  if (!id) return res.status(404).json(NOT_FOUND)
  try {
    const { count } = await prisma.exploreConversation.deleteMany({ where: { id, userId: req.user.id } })
    if (!count) return res.status(404).json(NOT_FOUND)
    res.status(204).end()
  } catch (err) {
    console.error('deleteConversation error:', err)
    res.status(500).json({ error: 'Server error' })
  }
}

// POST /api/explore/messages  { conversationId?, message }
// Without a conversationId a new chat is started. Nothing is saved unless
// Claude answers: then your message and the reply are saved together.
exports.sendMessage = async (req, res) => {
  const raw = req.body?.message
  if (typeof raw !== 'string' || !raw.trim()) return res.status(400).json({ error: 'Please write a message first' })
  const message = raw.trim()
  if (message.length > MESSAGE_MAX)
    return res.status(400).json({ error: `Please keep your message to ${MESSAGE_MAX} characters (it's ${message.length})` })

  const rawId = req.body?.conversationId
  const isNew = rawId === undefined || rawId === null
  const conversationId = isNew ? null : parseId(rawId)
  if (!isNew && !conversationId) return res.status(404).json(NOT_FOUND)

  const userId = req.user.id
  let history = []
  try {
    if (!isNew) {
      const conversation = await prisma.exploreConversation.findFirst({
        where: { id: conversationId, userId },
        select: { _count: { select: { messages: true } } }
      })
      if (!conversation) return res.status(404).json(NOT_FOUND)
      if (conversation._count.messages + 2 > CONVERSATION_MAX) return res.status(409).json(FULL)
      // The latest messages, oldest first. It has to start with one of yours.
      history = (await prisma.exploreMessage.findMany({
        where: { conversationId },
        orderBy: { id: 'desc' },
        take: HISTORY_MAX - 1,
        select: { role: true, content: true }
      })).reverse()
      while (history.length && history[0].role !== 'user') history.shift()
    }
  } catch (err) {
    console.error('sendMessage (load) error:', err)
    return res.status(500).json({ error: 'Server error' })
  }

  // Each message counts. Given back below if no reply is saved.
  const limit = await consumeAll([['exploreUser', userKey(userId)], ['exploreGlobal', ALL]])
  if (!limit.ok) return sendTooMany(res, limit.blocked)

  try {
    const visited = await prisma.visitedCountry.findMany({ where: { userId }, select: { countryName: true } })
    const sentAt = new Date()
    const userContent = [{ type: 'text', text: message }]

    const response = await anthropic.messages.create({
      model: MODEL,
      max_tokens: 1024,
      system: systemPromptFor(visited.map((c) => c.countryName), sentAt),
      messages: [...history.map(toParam), { role: 'user', content: userContent }]
    })

    const reply = textOf(response.content).trim()
    if (response.stop_reason === 'refusal' || !reply)
      throw new Error(`No usable reply (stop_reason: ${response.stop_reason})`)

    const saved = await prisma.$transaction(async (tx) => {
      let id = conversationId
      if (isNew) {
        id = (await tx.exploreConversation.create({ data: { title: titleFrom(message), userId }, select: { id: true } })).id
      } else {
        // Checked again: the chat may have been deleted, or filled by another
        // tab, while Claude was answering.
        const still = await tx.exploreConversation.findFirst({
          where: { id, userId },
          select: { _count: { select: { messages: true } } }
        })
        if (!still) throw new ChatGone()
        if (still._count.messages + 2 > CONVERSATION_MAX) throw new ChatFull()
      }
      const select = { id: true, role: true, content: true, createdAt: true }
      const userMessage = await tx.exploreMessage.create({
        data: { conversationId: id, role: 'user', content: userContent, createdAt: sentAt }, select
      })
      const assistantMessage = await tx.exploreMessage.create({
        data: { conversationId: id, role: 'assistant', content: response.content }, select
      })
      const conversation = await tx.exploreConversation.update({
        where: { id }, data: { updatedAt: new Date() }, select: { id: true, title: true, updatedAt: true }
      })
      return { conversation, userMessage, assistantMessage }
    })

    res.status(isNew ? 201 : 200).json({
      conversationId: saved.conversation.id,
      conversation: saved.conversation,
      reply,
      messages: [forDisplay(saved.userMessage), forDisplay(saved.assistantMessage)]
    })
  } catch (err) {
    await refundAll(limit.results).catch(() => {})
    if (err instanceof ChatGone) return res.status(404).json(NOT_FOUND)
    if (err instanceof ChatFull) return res.status(409).json(FULL)
    console.error('Explore error:', err)
    res.status(502).json({ error: "Explore couldn't answer right now. Please try again in a moment." })
  }
}

// For tests.
exports._internals = { titleFrom, textOf, todayText, CONVERSATION_MAX, HISTORY_MAX }
