// One-time migration: copy each old one-shot Explore plan (ExploreSession)
// into an Explore chat (ExploreConversation) holding two messages: your
// prompt and Claude's reply.
//
//   node scripts/migrate-explore-sessions.js           # dry run: print what would be copied
//   node scripts/migrate-explore-sessions.js --apply   # write the chats
//
// Needs the 20261229120000_add_explore_conversations migration applied first.
//
// Safe to run more than once: a session is skipped when the same user already
// has a chat created at the same moment whose first message is the same
// prompt. ExploreSession rows are only read, never changed or deleted.

const path = require('path')
require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true })

const prisma = require('../src/lib/prisma')

const APPLY = process.argv.includes('--apply')
const TITLE_MAX = 60

// Same rule as the Explore controller: first 60 characters, on one line.
const titleFrom = (text) => Array.from(text.replace(/\s+/g, ' ').trim()).slice(0, TITLE_MAX).join('').trim() || 'Trip plan'
const text = (t) => [{ type: 'text', text: t }]
const firstText = (content) => (Array.isArray(content) && content[0]?.type === 'text' ? content[0].text : null)

async function alreadyCopied(db, session) {
  const candidates = await db.exploreConversation.findMany({
    where: { userId: session.userId, createdAt: session.createdAt },
    select: { messages: { orderBy: { id: 'asc' }, take: 1, select: { role: true, content: true } } }
  })
  return candidates.some((c) => c.messages[0]?.role === 'user' && firstText(c.messages[0].content) === session.prompt)
}

async function main() {
  console.log(APPLY ? 'Mode: APPLY (writing chats)\n' : 'Mode: dry run (nothing written; pass --apply to write)\n')

  const sessions = await prisma.exploreSession.findMany({ orderBy: { id: 'asc' } })
  let copied = 0
  let skipped = 0

  for (const s of sessions) {
    const label = `ExploreSession ${s.id} (user ${s.userId}, ${s.createdAt.toISOString().slice(0, 10)}): "${titleFrom(s.prompt)}"`
    if (await alreadyCopied(prisma, s)) {
      skipped++
      console.log(`skip  ${label} (already copied)`)
      continue
    }
    if (!APPLY) {
      copied++
      console.log(`copy  ${label}`)
      continue
    }
    // One transaction per session, re-checked inside it, so a second run at
    // the same moment can't copy it twice.
    const done = await prisma.$transaction(async (tx) => {
      if (await alreadyCopied(tx, s)) return false
      const conversation = await tx.exploreConversation.create({
        data: { title: titleFrom(s.prompt), userId: s.userId, createdAt: s.createdAt, updatedAt: s.createdAt },
        select: { id: true }
      })
      await tx.exploreMessage.create({
        data: { conversationId: conversation.id, role: 'user', content: text(s.prompt), createdAt: s.createdAt }
      })
      await tx.exploreMessage.create({
        data: { conversationId: conversation.id, role: 'assistant', content: text(s.reply), createdAt: s.createdAt }
      })
      return conversation.id
    }, { isolationLevel: 'Serializable' })
    if (done) {
      copied++
      console.log(`copy  ${label} -> chat ${done}`)
    } else {
      skipped++
      console.log(`skip  ${label} (copied by another run)`)
    }
  }

  console.log(`\nScanned ${sessions.length} session(s).`)
  console.log(`${copied} ${APPLY ? 'copied' : 'would be copied'}, ${skipped} already copied.`)
}

main()
  .catch((err) => {
    console.error('Migration failed:', err.message)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
