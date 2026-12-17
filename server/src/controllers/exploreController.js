const Anthropic = require('@anthropic-ai/sdk')
const prisma = require('../lib/prisma')
const { consumeAll, refundAll, sendTooMany, userKey, ALL } = require('../lib/limits')

const MESSAGE_MAX = 1000

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })

exports.explore = async (req, res) => {
  const raw = req.body?.message
  if (typeof raw !== 'string' || !raw.trim()) return res.status(400).json({ error: 'Please describe the trip you have in mind' })
  const message = raw.trim()
  if (message.length > MESSAGE_MAX)
    return res.status(400).json({ error: `Please keep your message to ${MESSAGE_MAX} characters (it's ${message.length})` })

  // Checked (and counted) before Anthropic is called; given back if the
  // plan couldn't be made, so a failure doesn't use up a turn.
  const limit = await consumeAll([['exploreUser', userKey(req.user.id)], ['exploreGlobal', ALL]])
  if (!limit.ok) return sendTooMany(res, limit.blocked)

  try {
    const visited = await prisma.visitedCountry.findMany({
      where: { userId: req.user.id }
    })
    const visitedNames = visited.map(c => c.countryName)

    const systemPrompt = `You are a travel planning assistant for Nomads, a personal travel journal app.
The user has already visited: ${visitedNames.length ? visitedNames.join(', ') : 'no countries yet'}.
When suggesting destinations, prefer places they haven't visited, but you can suggest revisiting somewhere if it's a great fit for their request.
Give a clear, structured trip plan: suggested countries/cities, rough duration, estimated budget, and a few highlights for each.`

    const response = await anthropic.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 1024,
      system: systemPrompt,
      messages: [{ role: 'user', content: message }]
    })

    const reply = response.content[0].text

    await prisma.exploreSession.create({
      data: { prompt: message, reply, userId: req.user.id }
    })

    res.json({ reply })
  } catch (err) {
    console.error('Explore error:', err)
    await refundAll(limit.results).catch(() => {})
    res.status(502).json({ error: "Explore couldn't plan this trip right now. Please try again in a moment." })
  }
}

exports.getExploreHistory = async (req, res) => {
  try {
    const sessions = await prisma.exploreSession.findMany({
      where: { userId: req.user.id },
      orderBy: { createdAt: 'desc' }
    })
    res.json(sessions)
  } catch (err) {
    console.error('getExploreHistory error:', err)
    res.status(500).json({ error: 'Server error' })
  }
}
