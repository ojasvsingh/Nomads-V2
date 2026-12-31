const Anthropic = require('@anthropic-ai/sdk')
const prisma = require('../lib/prisma')
const { consumeAll, refundAll, sendTooMany, userKey, ALL } = require('../lib/limits')
const { TOOL_DEFINITIONS, runTool, toolLabel, toolSources } = require('../lib/exploreTools')
const { cleanPlan } = require('../lib/tripPlan')
const { tripResponse } = require('../lib/photos')
const { blockUnverified } = require('../lib/emailVerification')

const MESSAGE_MAX = 1000        // characters in one message
const CONVERSATION_MAX = 40     // messages the user can see (theirs and Claude's replies) in one chat
const HISTORY_MAX = 30          // messages sent to Anthropic, the new one included
const TITLE_MAX = 60            // characters of the first message used as the title

const MODEL = 'claude-haiku-4-5-20251001'
const MAX_TOKENS = 4000         // room for a day-by-day itinerary in propose_trip
const MAX_TOOL_ROUNDS = 5
const TOOL_TIME_MS = 45_000     // no new tool round starts after this (weather and place lookups are slow)
const DEADLINE_MS = 55_000      // the final answer must be back by about here (the Lambda timeout is 60 s)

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

// ---- stored messages ----
// Each ExploreMessage holds Anthropic content blocks. An exchange is saved as:
//   user [text]
//   assistant [text?, tool_use...]   } 0 to 5 tool rounds,
//   user [tool_result...]            } hidden from the chat
//   assistant [text]                 the reply

const blocksOf = (content) => (Array.isArray(content) ? content : [])

// A trip plan from propose_trip is kept with the reply as one extra block:
//   { type: 'nomads_plan', plan: { name, countryCodes, startDate, endDate, itinerary },
//     savedTripId?, savedAt? }
// It is never sent to Anthropic.
const PLAN_BLOCK = 'nomads_plan'
const planBlockOf = (content) => blocksOf(content).find((b) => b?.type === PLAN_BLOCK) || null
const hasBlock = (content, type) => blocksOf(content).some((b) => b?.type === type)

// A message the user sees: their own text, or Claude's reply. Tool turns are hidden.
const isVisible = (m) => !hasBlock(m.content, 'tool_use') && !hasBlock(m.content, 'tool_result')

// The text of a message's content blocks, for display.
const textOf = (content) => {
  if (typeof content === 'string') return content
  return blocksOf(content).filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n\n')
}

// What a reply shows about the tools behind it: chips ({ name, label }, one
// per tool, in order) and the outside data it used ('openstreetmap',
// 'open-meteo'), for the attribution under it.
function toolSummary(calls) {
  const names = []
  const sources = []
  for (const { name, input } of calls) {
    if (!names.includes(name)) names.push(name)
    for (const src of toolSources(name, input)) if (!sources.includes(src)) sources.push(src)
  }
  return { tools: names.map((name) => ({ name, label: toolLabel(name) || 'Checked your travel data' })), sources }
}

// Which button each plan in a conversation shows:
//   saved   this plan was saved and its trip still exists (tripId)
//   update  another plan here was saved and its trip still exists: saving
//           this one updates that trip (tripId)
//   new     saving creates a trip
// existing: the ids of the user's trips that still exist.
function planStatuses(rows, existing) {
  const plans = rows
    .filter((m) => m.role === 'assistant')
    .map((m) => ({ id: m.id, block: planBlockOf(m.content) }))
    .filter((x) => x.block)
  const live = (x) => Number.isInteger(x.block.savedTripId) && existing.has(x.block.savedTripId)
  // Most recently saved first.
  const saved = plans.filter(live).sort((a, b) => String(b.block.savedAt || '').localeCompare(String(a.block.savedAt || '')) || b.id - a.id)
  const out = new Map()
  for (const x of plans) {
    if (live(x)) { out.set(x.id, { status: 'saved', tripId: x.block.savedTripId }); continue }
    const other = saved.find((y) => y.id !== x.id)
    out.set(x.id, other ? { status: 'update', tripId: other.block.savedTripId } : { status: 'new', tripId: null })
  }
  return out
}

// The ids, among those plans point at, of trips the user still has.
async function existingTripIds(db, userId, rows) {
  const ids = [...new Set(rows.map((m) => planBlockOf(m.content)?.savedTripId).filter(Number.isInteger))]
  if (!ids.length) return new Set()
  const trips = await db.trip.findMany({ where: { userId, id: { in: ids } }, select: { id: true } })
  return new Set(trips.map((t) => t.id))
}

const planForDisplay = (block, status) => block && ({
  name: block.plan.name, countryCodes: block.plan.countryCodes, startDate: block.plan.startDate,
  endDate: block.plan.endDate, itinerary: block.plan.itinerary, ...(status || { status: 'new', tripId: null })
})

const forDisplay = (m, calls, statuses) => {
  const plan = m.role === 'assistant' ? planBlockOf(m.content) : null
  return {
    id: m.id, role: m.role, text: textOf(m.content), createdAt: m.createdAt,
    ...(m.role === 'assistant' && toolSummary(calls || [])),
    ...(plan && { plan: planForDisplay(plan, statuses?.get(m.id)) })
  }
}

// The chat as the user sees it: tool turns left out, and each reply carries
// a summary of the tools used to write it, and its plan if it has one.
function displayMessages(rows, statuses) {
  const out = []
  let calls = []
  for (const m of rows) {
    if (m.role === 'assistant' && hasBlock(m.content, 'tool_use')) {
      for (const b of blocksOf(m.content)) if (b?.type === 'tool_use') calls.push({ name: b.name, input: b.input })
      continue
    }
    if (!isVisible(m)) continue
    if (m.role === 'user') {
      calls = []
      out.push(forDisplay(m))
    } else {
      out.push(forDisplay(m, calls, statuses))
      calls = []
    }
  }
  return out
}

// Blocks as Anthropic expects them back. Response-only fields are dropped
// (text citations: null, tool_use caller); anything else passes unchanged.
const toParamBlock = (b) => {
  if (b?.type === 'text') return { type: 'text', text: b.text }
  if (b?.type === 'tool_use') return { type: 'tool_use', id: b.id, name: b.name, input: b.input }
  return b
}
const toParam = (m) => ({
  role: m.role,
  content: Array.isArray(m.content) ? m.content.filter((b) => b?.type !== PLAN_BLOCK).map(toParamBlock) : m.content
})

// The latest whole exchanges that fit in HISTORY_MAX - 1 messages (the new
// message makes HISTORY_MAX). Cutting only at the start of an exchange means
// the history always starts with the user's own text and never separates a
// tool_use from its tool_result.
function trimHistory(rows) {
  const exchanges = []
  for (const m of rows) {
    if (m.role === 'user' && isVisible(m)) exchanges.push([m])
    else if (exchanges.length) exchanges[exchanges.length - 1].push(m)
  }
  const kept = []
  let size = 0
  for (let i = exchanges.length - 1; i >= 0; i--) {
    if (size + exchanges[i].length > HISTORY_MAX - 1) break
    kept.unshift(exchanges[i])
    size += exchanges[i].length
  }
  return kept.flat()
}

const visibleCount = (rows) => rows.filter(isVisible).length

// ---- prompt ----

// "Tuesday, 29 December 2026" (UTC).
const todayText = (now = new Date()) =>
  now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

const systemPromptFor = (now) => `You are a travel planning assistant for Nomads, a personal travel journal app.

You have read-only tools for this user's own travel data: list_my_trips, get_trip_details, search_my_memories and get_travel_stats. Use them whenever the user mentions their own trips, memories, past travels or where they have been, and before saying anything about their travel history. Never invent trips, memories, dates or places the user has been: only describe what the tools return, and if the tools don't show something, say so.

You can also propose a trip plan with propose_trip. Build it only from what the user has agreed to in this conversation (places, dates, length, pace). When they have settled on a plan, or ask you to save one, call propose_trip with a day-by-day itinerary in markdown, then tell them they can save it with the "Save as trip" button under your reply. propose_trip does not save anything and you cannot save trips yourself: never say a trip was saved, created or added to their trips. If propose_trip returns errors, fix them and call it again.

You also have two outside tools. Use search_places when you're unsure where a place is or which place the user means. Use get_weather whenever the user asks about weather, climate, what to pack, or the best time to visit, instead of guessing. get_weather returns either a forecast (for dates within the next 16 days) or what's typical for those dates based on the last 3 years; always say clearly which one your numbers are, and never call typical weather a forecast.

When suggesting destinations, check where they have already been (get_travel_stats) and prefer places they haven't visited, but you can suggest revisiting somewhere if it's a great fit for their request. You can still plan new trips from your general knowledge. Give a clear, structured trip plan: suggested countries/cities, rough duration, estimated budget, and a few highlights for each.

Today's date is ${todayText(now)}.`

// The first TITLE_MAX characters, on one line. Array.from keeps emoji whole.
const titleFrom = (message) => Array.from(message.replace(/\s+/g, ' ').trim()).slice(0, TITLE_MAX).join('').trim()

// ---- agent loop ----

class NoReply extends Error {}

// Calls Claude with the tools, running any it asks for, until it answers in
// text. After MAX_TOOL_ROUNDS rounds or TOOL_TIME_MS, it asks once more with
// tool_choice "none" (the tools must still be sent, since the history holds
// tool_use blocks), so the exchange always ends in a text reply.
// Returns the hidden tool turns to save, the final reply blocks and a summary for the log.
async function runAgent(userId, system, history) {
  const started = Date.now()
  const elapsed = () => Date.now() - started
  const messages = [...history]
  const turns = []
  const toolsUsed = []
  const toolCalls = []
  let plan = null // the last plan propose_trip accepted in this reply
  let rounds = 0
  let failedTools = 0
  let stopped = 'answered'

  const ask = (extra, options) => anthropic.messages.create(
    { model: MODEL, max_tokens: MAX_TOKENS, system, tools: TOOL_DEFINITIONS, messages, ...extra },
    options
  )
  const lateOptions = () => ({ timeout: Math.max(3_000, DEADLINE_MS - elapsed()), maxRetries: 0 })

  const log = (fields) => console.log(JSON.stringify({
    event: 'explore_agent', rounds, tools: toolsUsed, failed_tools: failedTools, stopped, ms: elapsed(), ...fields
  }))

  let response
  try {
    // The first call may retry once; later ones get only the time left.
    response = await ask({}, { timeout: 20_000, maxRetries: 1 })

    while (response.stop_reason === 'tool_use') {
      const toolUses = response.content.filter((b) => b.type === 'tool_use')
      if (!toolUses.length) break
      const askedAt = new Date()
      // Each runTool resolves (never throws), so one failing tool doesn't stop the others.
      const results = await Promise.all(toolUses.map((b) => runTool(userId, b)))
      results.forEach((r, i) => { if (toolUses[i].name === 'propose_trip' && r.ok && r.data?._plan) plan = r.data._plan })
      rounds++
      failedTools += results.filter((r) => !r.ok).length
      toolUses.forEach((b) => { toolsUsed.push(b.name); toolCalls.push({ name: b.name, input: b.input }) })
      const resultBlocks = results.map((r) => r.block)
      turns.push(
        { role: 'assistant', content: response.content, createdAt: askedAt },
        { role: 'user', content: resultBlocks, createdAt: new Date() }
      )
      messages.push({ role: 'assistant', content: response.content.map(toParamBlock) }, { role: 'user', content: resultBlocks })

      if (rounds >= MAX_TOOL_ROUNDS) { stopped = 'max_rounds'; break }
      if (elapsed() >= TOOL_TIME_MS) { stopped = 'time'; break }
      response = await ask({}, lateOptions())
    }

    if (stopped !== 'answered') response = await ask({ tool_choice: { type: 'none' } }, lateOptions())
  } catch (err) {
    log({ ok: false, error: err.constructor?.name || 'Error', status: err.status })
    throw err
  }

  // Only the text is kept: a reply cut off by max_tokens could end in a
  // half-written tool_use with no result, which would break later requests.
  const reply = response.content.filter((b) => b.type === 'text' && typeof b.text === 'string' && b.text.trim())
  if (response.stop_reason === 'refusal' || !reply.length) {
    log({ ok: false, stop_reason: response.stop_reason })
    throw new NoReply(`No usable reply (stop_reason: ${response.stop_reason})`)
  }
  log({ ok: true, stop_reason: response.stop_reason })
  return { turns, reply: plan ? [...reply, { type: PLAN_BLOCK, plan }] : reply, toolCalls }
}

class ChatGone extends Error {}
class ChatFull extends Error {}

const messageSelect = { id: true, role: true, content: true, createdAt: true }

// ---- endpoints ----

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
        messages: { orderBy: { id: 'asc' }, select: messageSelect }
      }
    })
    if (!conversation) return res.status(404).json(NOT_FOUND)
    const statuses = planStatuses(conversation.messages, await existingTripIds(prisma, req.user.id, conversation.messages))
    res.json({ ...conversation, messages: displayMessages(conversation.messages, statuses) })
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
// Claude's final reply arrives: then the whole exchange (your message, any
// tool turns, the reply) is saved together, in order.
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
    if (await blockUnverified(req, res, 'use Explore')) return
    if (!isNew) {
      const conversation = await prisma.exploreConversation.findFirst({
        where: { id: conversationId, userId },
        select: { messages: { orderBy: { id: 'asc' }, select: { role: true, content: true } } }
      })
      if (!conversation) return res.status(404).json(NOT_FOUND)
      if (visibleCount(conversation.messages) + 2 > CONVERSATION_MAX) return res.status(409).json(FULL)
      history = trimHistory(conversation.messages)
    }
  } catch (err) {
    console.error('sendMessage (load) error:', err)
    return res.status(500).json({ error: 'Server error' })
  }

  // One message counts once, however many tool rounds it takes. Given back
  // below if no reply is saved.
  const limit = await consumeAll([['exploreUser', userKey(userId)], ['exploreGlobal', ALL]])
  if (!limit.ok) return sendTooMany(res, limit.blocked)

  try {
    const sentAt = new Date()
    const userContent = [{ type: 'text', text: message }]
    const { turns, reply, toolCalls } = await runAgent(
      userId, systemPromptFor(sentAt), [...history.map(toParam), { role: 'user', content: userContent }]
    )

    const saved = await prisma.$transaction(async (tx) => {
      let id = conversationId
      if (isNew) {
        id = (await tx.exploreConversation.create({ data: { title: titleFrom(message), userId }, select: { id: true } })).id
      } else {
        // Checked again: the chat may have been deleted, or filled by another
        // tab, while Claude was answering.
        const still = await tx.exploreConversation.findFirst({
          where: { id, userId },
          select: { messages: { select: { role: true, content: true } } }
        })
        if (!still) throw new ChatGone()
        if (visibleCount(still.messages) + 2 > CONVERSATION_MAX) throw new ChatFull()
      }
      const save = (role, content, createdAt) =>
        tx.exploreMessage.create({ data: { conversationId: id, role, content, createdAt }, select: messageSelect })
      // One at a time, so the ids keep the exchange in order.
      const userMessage = await save('user', userContent, sentAt)
      for (const t of turns) await save(t.role, t.content, t.createdAt)
      const assistantMessage = await save('assistant', reply, new Date())
      const conversation = await tx.exploreConversation.update({
        where: { id }, data: { updatedAt: new Date() }, select: { id: true, title: true, updatedAt: true }
      })
      return { conversation, userMessage, assistantMessage }
    })

    // A new plan may update a trip an earlier plan here was saved as.
    let statuses
    if (planBlockOf(reply)) {
      const rows = await prisma.exploreMessage.findMany({
        where: { conversationId: saved.conversation.id, role: 'assistant' }, select: { id: true, role: true, content: true }
      })
      statuses = planStatuses(rows, await existingTripIds(prisma, userId, rows))
    }

    res.status(isNew ? 201 : 200).json({
      conversationId: saved.conversation.id,
      conversation: saved.conversation,
      reply: textOf(reply),
      messages: [forDisplay(saved.userMessage), forDisplay(saved.assistantMessage, toolCalls, statuses)]
    })
  } catch (err) {
    await refundAll(limit.results).catch(() => {})
    if (err instanceof ChatGone) return res.status(404).json(NOT_FOUND)
    if (err instanceof ChatFull) return res.status(409).json(FULL)
    console.error('Explore error:', err)
    res.status(502).json({ error: "Explore couldn't answer right now. Please try again in a moment." })
  }
}

// POST /api/explore/plans/save  { conversationId, messageId, overrides? }
// Saves the plan stored with that reply as a private trip, or updates the
// trip this conversation's plans were already saved as (rule: one trip per
// conversation while it exists). Only the name, countries, dates and plan
// notes are ever written; memories, photos, cover, visibility and share link
// are never touched. Saving the same plan again returns the same trip.
// overrides ({ name, countryCodes, startDate, endDate, planNotes }) come from
// the "Edit details first" form and replace the plan's values.
class PlanMissing extends Error {}
const PLAN_MISSING = { error: "This plan isn't available any more." }

exports.savePlan = async (req, res) => {
  const userId = req.user.id
  const conversationId = parseId(req.body?.conversationId)
  const messageId = parseId(req.body?.messageId)
  if (!conversationId || !messageId) return res.status(404).json(PLAN_MISSING)

  let overrides = null
  if (req.body.overrides !== undefined && req.body.overrides !== null) {
    const o = req.body.overrides
    if (typeof o !== 'object' || Array.isArray(o)) return res.status(400).json({ error: 'overrides must be an object' })
    const { plan, errors } = cleanPlan(
      { name: o.name, countryCodes: o.countryCodes, startDate: o.startDate, endDate: o.endDate, itinerary: o.planNotes },
      { requireItinerary: false }
    )
    if (errors) return res.status(400).json({ error: errors.join(' ') })
    overrides = plan
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      // One save at a time per conversation, so two clicks can't make two trips.
      const locked = await tx.$queryRaw`SELECT id FROM "ExploreConversation" WHERE id = ${conversationId} AND "userId" = ${userId} FOR UPDATE`
      if (!locked.length) throw new PlanMissing()

      const rows = await tx.exploreMessage.findMany({
        where: { conversationId, role: 'assistant' }, orderBy: { id: 'asc' }, select: { id: true, role: true, content: true }
      })
      const message = rows.find((m) => m.id === messageId)
      const block = message && planBlockOf(message.content)
      if (!block) throw new PlanMissing()

      const status = planStatuses(rows, await existingTripIds(tx, userId, rows)).get(messageId)
      const p = overrides || block.plan
      const fields = {
        name: p.name, countryCodes: p.countryCodes,
        startDate: new Date(`${p.startDate}T00:00:00Z`), endDate: new Date(`${p.endDate}T00:00:00Z`),
        planNotes: p.itinerary || null
      }

      let trip
      let action
      if (status.status === 'saved' && !overrides) {
        trip = await tx.trip.findUnique({ where: { id: status.tripId } })
        action = 'existing'
      } else if (status.status === 'saved' || status.status === 'update') {
        trip = await tx.trip.update({ where: { id: status.tripId }, data: fields })
        action = 'updated'
      } else {
        trip = await tx.trip.create({ data: { ...fields, isPublic: false, userId } })
        action = 'created'
      }

      // This plan now owns the trip; any other plan pointing at it lets go.
      const savedAt = new Date().toISOString()
      for (const m of rows) {
        const b = planBlockOf(m.content)
        if (!b) continue
        const mine = m.id === messageId
        if (!mine && b.savedTripId !== trip.id) continue
        const next = m.content.map((x) => {
          if (x?.type !== PLAN_BLOCK) return x
          if (mine) return { ...x, savedTripId: trip.id, savedAt: action === 'existing' ? (x.savedAt || savedAt) : savedAt }
          const { savedTripId, savedAt: _old, ...rest } = x
          return rest
        })
        await tx.exploreMessage.update({ where: { id: m.id }, data: { content: next } })
        m.content = next
      }

      const statuses = planStatuses(rows, await existingTripIds(tx, userId, rows))
      return {
        action, trip,
        plans: [...statuses].map(([id, s]) => ({ messageId: id, ...s }))
      }
    })

    console.log(JSON.stringify({ event: 'explore_plan_saved', action: result.action }))
    res.status(result.action === 'created' ? 201 : 200).json({
      action: result.action,
      tripId: result.trip.id,
      trip: await tripResponse(result.trip),
      plans: result.plans
    })
  } catch (err) {
    if (err instanceof PlanMissing) return res.status(404).json(PLAN_MISSING)
    console.error('savePlan error:', err)
    res.status(500).json({ error: "Couldn't save the trip. Please try again." })
  }
}

// For tests.
exports._internals = { titleFrom, textOf, todayText, trimHistory, displayMessages, planStatuses, isVisible, CONVERSATION_MAX, HISTORY_MAX }
