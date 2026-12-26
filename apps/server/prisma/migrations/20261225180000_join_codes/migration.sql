-- CreateTable
CREATE TABLE "JoinCode" (
    "code" TEXT NOT NULL,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JoinCode_pkey" PRIMARY KEY ("code")
);

-- CreateIndex
CREATE UNIQUE INDEX "JoinCode_userId_key" ON "JoinCode"("userId");

-- AddForeignKey
ALTER TABLE "JoinCode" ADD CONSTRAINT "JoinCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- As every other table: nothing is readable through Supabase's public API.
ALTER TABLE "JoinCode" ENABLE ROW LEVEL SECURITY;
