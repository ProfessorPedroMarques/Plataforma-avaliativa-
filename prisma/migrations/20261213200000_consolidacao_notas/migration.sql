-- CreateEnum
CREATE TYPE "GroupFormula" AS ENUM ('POINTS', 'WEIGHTS');

-- CreateEnum
CREATE TYPE "IndividualFormula" AS ENUM ('PLATFORM', 'GROUP_AVERAGE');

-- AlterTable
ALTER TABLE "criteria" ADD COLUMN     "archived" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "presentation_criteria" ADD COLUMN     "guidance" TEXT;

-- CreateTable
CREATE TABLE "grading_rules" (
    "id" TEXT NOT NULL,
    "groupFormula" "GroupFormula" NOT NULL,
    "documentWeight" DECIMAL(8,2),
    "presentationWeight" DECIMAL(8,2),
    "individualFormula" "IndividualFormula" NOT NULL,
    "justification" TEXT,
    "confirmedById" TEXT NOT NULL,
    "confirmedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "grading_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "group_consolidations" (
    "id" TEXT NOT NULL,
    "activityId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "documentGrade" DECIMAL(5,2) NOT NULL,
    "presentationGrade" DECIMAL(5,2) NOT NULL,
    "groupGrade" DECIMAL(5,2) NOT NULL,
    "memory" JSONB NOT NULL,
    "justification" TEXT,
    "publishedById" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "group_consolidations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "student_consolidations" (
    "id" TEXT NOT NULL,
    "consolidationId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "individualAverage" DECIMAL(5,2) NOT NULL,
    "finalGrade" DECIMAL(5,2) NOT NULL,
    "memory" JSONB NOT NULL,

    CONSTRAINT "student_consolidations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "grading_rules_confirmedAt_idx" ON "grading_rules"("confirmedAt");

-- CreateIndex
CREATE INDEX "group_consolidations_groupId_idx" ON "group_consolidations"("groupId");

-- CreateIndex
CREATE UNIQUE INDEX "group_consolidations_activityId_groupId_version_key" ON "group_consolidations"("activityId", "groupId", "version");

-- CreateIndex
CREATE INDEX "student_consolidations_studentId_idx" ON "student_consolidations"("studentId");

-- CreateIndex
CREATE UNIQUE INDEX "student_consolidations_consolidationId_studentId_key" ON "student_consolidations"("consolidationId", "studentId");

-- AddForeignKey
ALTER TABLE "grading_rules" ADD CONSTRAINT "grading_rules_confirmedById_fkey" FOREIGN KEY ("confirmedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_consolidations" ADD CONSTRAINT "group_consolidations_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "activities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_consolidations" ADD CONSTRAINT "group_consolidations_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "student_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_consolidations" ADD CONSTRAINT "group_consolidations_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "grading_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_consolidations" ADD CONSTRAINT "group_consolidations_publishedById_fkey" FOREIGN KEY ("publishedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_consolidations" ADD CONSTRAINT "student_consolidations_consolidationId_fkey" FOREIGN KEY ("consolidationId") REFERENCES "group_consolidations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_consolidations" ADD CONSTRAINT "student_consolidations_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

