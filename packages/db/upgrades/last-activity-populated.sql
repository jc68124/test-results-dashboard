-- Substitute for 20260819085928_create_run_last_activity on a populated D1 database.
-- Requires 20260728123431_create_indexes. Run once, atomically, with ingestion paused.
-- Rebuild the complete dependency tree. Dropping the original Run first would cascade.
CREATE TABLE "new_Run" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "publicId" TEXT NOT NULL,
    "projectId" INTEGER NOT NULL,
    "framework" TEXT NOT NULL,
    "frameworkVersion" TEXT NOT NULL,
    "browser" TEXT NOT NULL,
    "browserVersion" TEXT NOT NULL,
    "os" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "startedAt" DATETIME NOT NULL,
    "endedAt" DATETIME,
    "lastActivityAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Run_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Run" ("browser", "browserVersion", "createdAt", "endedAt", "framework", "frameworkVersion", "id", "os", "projectId", "publicId", "startedAt", "status", "updatedAt", "lastActivityAt") SELECT "browser", "browserVersion", "createdAt", "endedAt", "framework", "frameworkVersion", "id", "os", "projectId", "publicId", "startedAt", "status", "updatedAt", "updatedAt" FROM "Run";

CREATE TABLE "new_Spec" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "runId" INTEGER NOT NULL,
    "filename" TEXT NOT NULL,
    "tests" INTEGER NOT NULL,
    "passed" INTEGER NOT NULL,
    "failed" INTEGER NOT NULL,
    "pending" INTEGER NOT NULL,
    "skipped" INTEGER NOT NULL,
    "duration" INTEGER NOT NULL,
    "startedAt" DATETIME NOT NULL,
    "endedAt" DATETIME NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "message" TEXT,
    CONSTRAINT "Spec_runId_fkey" FOREIGN KEY ("runId") REFERENCES "new_Run" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Spec" ("duration", "endedAt", "failed", "filename", "id", "message", "passed", "pending", "runId", "skipped", "startedAt", "status", "tests") SELECT "duration", "endedAt", "failed", "filename", "id", "message", "passed", "pending", "runId", "skipped", "startedAt", coalesce("status", 'running') AS "status", "tests" FROM "Spec";

CREATE TABLE "new_SpecTest" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "specId" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "duration" INTEGER NOT NULL,
    "message" TEXT,
    "trace" TEXT,
    CONSTRAINT "SpecTest_specId_fkey" FOREIGN KEY ("specId") REFERENCES "new_Spec" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_SpecTest" ("duration", "id", "message", "specId", "status", "title", "trace") SELECT "duration", "id", "message", "specId", "status", "title", "trace" FROM "SpecTest";

CREATE TABLE "new_SpecTestAttempt" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "specTestId" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "message" TEXT,
    "trace" TEXT,
    CONSTRAINT "SpecTestAttempt_specTestId_fkey" FOREIGN KEY ("specTestId") REFERENCES "new_SpecTest" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_SpecTestAttempt" ("id", "message", "specTestId", "status", "trace") SELECT "id", "message", "specTestId", "status", "trace" FROM "SpecTestAttempt";

DROP TABLE "SpecTestAttempt";
DROP TABLE "SpecTest";
DROP TABLE "Spec";
DROP TABLE "Run";

ALTER TABLE "new_Run" RENAME TO "Run";
CREATE UNIQUE INDEX "Run_publicId_key" ON "Run"("publicId");
CREATE INDEX "Run_projectId_startedAt_idx" ON "Run"("projectId", "startedAt");
CREATE INDEX "Run_projectId_status_idx" ON "Run"("projectId", "status");
ALTER TABLE "new_Spec" RENAME TO "Spec";
CREATE UNIQUE INDEX "Spec_runId_filename_key" ON "Spec"("runId", "filename");
ALTER TABLE "new_SpecTest" RENAME TO "SpecTest";
CREATE INDEX "SpecTest_specId_idx" ON "SpecTest"("specId");
ALTER TABLE "new_SpecTestAttempt" RENAME TO "SpecTestAttempt";
CREATE INDEX "SpecTestAttempt_specTestId_idx" ON "SpecTestAttempt"("specTestId");
