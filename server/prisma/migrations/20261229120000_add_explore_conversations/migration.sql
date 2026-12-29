-- Adds Explore conversations and their messages. Only adds a new enum, two
-- new tables, their indexes and foreign keys; no existing table or row is
-- touched (ExploreSession stays as it is).

-- CreateEnum
CREATE TYPE "ExploreRole" AS ENUM ('user', 'assistant');

-- CreateTable
CREATE TABLE "ExploreConversation" (
    "id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExploreConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExploreMessage" (
    "id" SERIAL NOT NULL,
    "conversationId" INTEGER NOT NULL,
    "role" "ExploreRole" NOT NULL,
    "content" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExploreMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ExploreConversation_userId_updatedAt_idx" ON "ExploreConversation"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX "ExploreMessage_conversationId_id_idx" ON "ExploreMessage"("conversationId", "id");

-- AddForeignKey
ALTER TABLE "ExploreConversation" ADD CONSTRAINT "ExploreConversation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExploreMessage" ADD CONSTRAINT "ExploreMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "ExploreConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
