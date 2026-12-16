// One-time migration: convert stored photo URLs to bare filenames in
// Memory.photos and Trip.coverPhoto.
//
//   node scripts/migrate-photo-filenames.js           # dry run: print changes only
//   node scripts/migrate-photo-filenames.js --apply   # write the changes
//
// Safe to run more than once: rows already holding filenames are skipped.
// URLs that don't point at our uploads path are left as they are and listed.

const path = require('path')
require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true })

const prisma = require('../src/lib/prisma')
const { toFilename } = require('../src/lib/storage')

const APPLY = process.argv.includes('--apply')
const isUrl = (v) => typeof v === 'string' && /^https?:\/\//i.test(v)

async function main() {
  console.log(APPLY ? 'Mode: APPLY (writing changes)\n' : 'Mode: dry run (no changes written; pass --apply to write)\n')

  const updates = []
  const skipped = []

  const memories = await prisma.memory.findMany({ select: { id: true, photos: true }, orderBy: { id: 'asc' } })
  for (const m of memories) {
    const next = m.photos.map(toFilename)
    m.photos.forEach((v, i) => { if (isUrl(next[i])) skipped.push(`Memory ${m.id}: ${v}`) })
    if (next.some((v, i) => v !== m.photos[i])) {
      console.log(`Memory ${m.id}`)
      m.photos.forEach((v, i) => { if (v !== next[i]) console.log(`  ${v}\n    -> ${next[i]}`) })
      updates.push(prisma.memory.update({ where: { id: m.id }, data: { photos: next } }))
    }
  }

  const trips = await prisma.trip.findMany({ select: { id: true, coverPhoto: true }, orderBy: { id: 'asc' } })
  for (const t of trips) {
    const next = toFilename(t.coverPhoto)
    if (isUrl(next)) skipped.push(`Trip ${t.id}: ${t.coverPhoto}`)
    if (next !== t.coverPhoto) {
      console.log(`Trip ${t.id} coverPhoto\n  ${t.coverPhoto}\n    -> ${next}`)
      updates.push(prisma.trip.update({ where: { id: t.id }, data: { coverPhoto: next } }))
    }
  }

  console.log(`\nScanned ${memories.length} memories and ${trips.length} trips.`)
  console.log(`${updates.length} row(s) ${APPLY ? 'to update' : 'would be updated'}.`)
  if (skipped.length) {
    console.log(`\nLeft unchanged (not an uploads URL):`)
    skipped.forEach((s) => console.log(`  ${s}`))
  }

  if (APPLY && updates.length) {
    await prisma.$transaction(updates)
    console.log(`\nUpdated ${updates.length} row(s).`)
  }
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
