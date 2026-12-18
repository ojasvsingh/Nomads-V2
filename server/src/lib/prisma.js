const { PrismaClient } = require('@prisma/client')
const { PrismaPg } = require('@prisma/adapter-pg')
const pg = require('pg')
require('dotenv').config({ quiet: true })

// A small pool: on AWS Lambda every running instance has its own pool, so
// a large one multiplies quickly against the database's connection limit
// (e.g. on Neon). DB_POOL_MAX changes it (default 3).
const DEFAULT_POOL_MAX = 3
const rawMax = process.env.DB_POOL_MAX
const poolMax = rawMax === undefined || rawMax === '' ? DEFAULT_POOL_MAX : Number(rawMax)
if (!Number.isInteger(poolMax) || poolMax < 1)
  throw new Error(`DB_POOL_MAX must be a whole number of at least 1 (got "${rawMax}").`)

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: poolMax,
  idleTimeoutMillis: 10000, //       let idle connections go (frozen Lambdas keep none open for long)
  connectionTimeoutMillis: 10000 //  fail a request rather than wait forever for a connection
})
const adapter = new PrismaPg(pool)
const prisma = new PrismaClient({ adapter })

module.exports = prisma
