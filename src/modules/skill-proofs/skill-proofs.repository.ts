import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, eq, inArray, type SQL } from 'drizzle-orm';
import { skillName } from '@/common/i18n/localized-columns';
import { EntityRepository } from '@/common/repositories/entity.repository';
import { DRIZZLE, type DrizzleDB } from '@/database/database.module';
import {
  advisorProfiles,
  advisorSkills,
  skillProofDocuments,
  skills,
  user,
} from '@/database/schema';
import type { OwnSkillProofRow } from './dtos/own-skill-proof-response.dto';
import type { SkillProofQueryDto } from './dtos/skill-proof-query.dto';
import type { SkillProofRow } from './dtos/skill-proof-response.dto';
import type { SkillProofReviewStatus } from './skill-proofs.constants';

/**
 * The owner's view of a document, shared by their list and by a fresh upload. A
 * function, not a constant: the skill's name is read in the request's language,
 * which is only known once a query is built.
 */
const ownColumns = () => ({
  id: skillProofDocuments.id,
  skillId: skillProofDocuments.skillId,
  skillName: skillName(),
  originalFileName: skillProofDocuments.originalFileName,
  reviewStatus: skillProofDocuments.reviewStatus,
  rejectionReason: skillProofDocuments.rejectionReason,
  reviewedAt: skillProofDocuments.reviewedAt,
  createdAt: skillProofDocuments.createdAt,
});

/** The columns a review writes. Nothing else about the document is a reviewer's to change. */
export interface SkillProofReview {
  reviewStatus: SkillProofReviewStatus;
  rejectionReason: string | null;
  reviewedByAdminId: string;
  reviewedAt: Date | null;
}

@Injectable()
export class SkillProofsRepository extends EntityRepository<
  typeof skillProofDocuments
> {
  constructor(@Inject(DRIZZLE) db: DrizzleDB) {
    super(db, skillProofDocuments);
  }

  /**
   * One page of the admin queue, oldest submission first so the longest wait is at the
   * top, with the id as a tiebreak so paging is stable.
   */
  findManyForAdmin(
    query: SkillProofQueryDto,
    options: { limit: number; offset: number },
  ): Promise<SkillProofRow[]> {
    return this.selectForAdmin(this.queueWhere(query))
      .orderBy(asc(skillProofDocuments.createdAt), asc(skillProofDocuments.id))
      .limit(options.limit)
      .offset(options.offset);
  }

  /**
   * Counted over the same two joins the page uses, not through the inherited `count()`.
   *
   * The inherited one selects `from(skill_proof_documents)` alone, and this queue's
   * page joins `user` and `skills`. That mismatch is exactly what made
   * `GET /api/v1/services` answer 500 for every request — a WHERE naming a table
   * absent from the FROM, which Postgres rejects. Even with the filter touching only
   * `skill_proof_documents`, as it does today, the inner joins can drop a row: a
   * document whose skill row is gone is not on the page, so it must not be in the
   * total either, or the last page comes back empty.
   */
  async countForAdmin(query: SkillProofQueryDto): Promise<number> {
    const [row] = await this.db
      .select({ value: count() })
      .from(skillProofDocuments)
      .innerJoin(user, eq(user.id, skillProofDocuments.advisorId))
      .innerJoin(skills, eq(skills.id, skillProofDocuments.skillId))
      .where(this.queueWhere(query));
    return row?.value ?? 0;
  }

  async findOneForAdmin(proofId: string): Promise<SkillProofRow | undefined> {
    const [row] = await this.selectForAdmin(
      eq(skillProofDocuments.id, proofId),
    ).limit(1);
    return row;
  }

  /** The Advisor's own documents, newest last so the list reads in submission order. */
  findManyForAdvisor(
    advisorId: string,
    options: { limit: number; offset: number },
  ): Promise<OwnSkillProofRow[]> {
    return this.selectForAdvisor(eq(skillProofDocuments.advisorId, advisorId))
      .orderBy(asc(skillProofDocuments.createdAt), asc(skillProofDocuments.id))
      .limit(options.limit)
      .offset(options.offset);
  }

  /** Whether the user has applied — the profile a proof document hangs off. */
  async applicationExists(advisorId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ userId: advisorProfiles.userId })
      .from(advisorProfiles)
      .where(eq(advisorProfiles.userId, advisorId))
      .limit(1);
    return row !== undefined;
  }

  async skillExists(skillId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: skills.id })
      .from(skills)
      .where(eq(skills.id, skillId))
      .limit(1);
    return row !== undefined;
  }

  /**
   * Files a proof document for review and claims the skill it proves, together.
   *
   * Figma's Stage 3 pairs each skill with its proof, so uploading one is also how the
   * applicant says they have the skill. The claim is idempotent — a second proof for
   * the same skill adds a document, not a second claim.
   */
  createForAdvisor(document: {
    advisorId: string;
    skillId: string;
    objectKey: string;
    originalFileName: string;
  }): Promise<OwnSkillProofRow> {
    return this.db.transaction(async (tx) => {
      // Same lock as `withdraw`, so a claim is not removed under a new document.
      await tx
        .select({ userId: advisorProfiles.userId })
        .from(advisorProfiles)
        .where(eq(advisorProfiles.userId, document.advisorId))
        .for('update');
      await tx
        .insert(advisorSkills)
        .values({ advisorId: document.advisorId, skillId: document.skillId })
        .onConflictDoNothing();
      const [created] = await tx
        .insert(skillProofDocuments)
        .values(document)
        .returning({ id: skillProofDocuments.id });
      const [row] = await tx
        .select(ownColumns())
        .from(skillProofDocuments)
        .innerJoin(skills, eq(skills.id, skillProofDocuments.skillId))
        .where(eq(skillProofDocuments.id, created.id));
      return row;
    });
  }

  /** Counted over the same join the owner's page uses, for the same reason as above. */
  async countForAdvisor(advisorId: string): Promise<number> {
    const [row] = await this.db
      .select({ value: count() })
      .from(skillProofDocuments)
      .innerJoin(skills, eq(skills.id, skillProofDocuments.skillId))
      .where(eq(skillProofDocuments.advisorId, advisorId));
    return row?.value ?? 0;
  }

  /**
   * Withdraws a document that is still pending or approved, and keeps the skill claim
   * in step. An approved document is how the skill is held, so withdrawing it removes
   * the skill and every live document for it. A pending one removes the claim only when
   * no other document still backs it. `undefined` means the status allows neither.
   */
  withdraw(
    advisorId: string,
    proofId: string,
  ): Promise<OwnSkillProofRow | undefined> {
    return this.db.transaction(async (tx) => {
      // One claim change at a time per Advisor: two withdrawals running together would
      // each see the other's document as still backing the skill, and both keep it.
      await tx
        .select({ userId: advisorProfiles.userId })
        .from(advisorProfiles)
        .where(eq(advisorProfiles.userId, advisorId))
        .for('update');
      // Locked, so an admin cannot decide it between this read and the writes below.
      const [proof] = await tx
        .select({
          advisorId: skillProofDocuments.advisorId,
          skillId: skillProofDocuments.skillId,
          reviewStatus: skillProofDocuments.reviewStatus,
        })
        .from(skillProofDocuments)
        .where(eq(skillProofDocuments.id, proofId))
        .for('update');
      if (
        proof?.reviewStatus !== 'PENDING' &&
        proof?.reviewStatus !== 'APPROVED'
      ) {
        return undefined;
      }
      const sameSkill = and(
        eq(skillProofDocuments.advisorId, proof.advisorId),
        eq(skillProofDocuments.skillId, proof.skillId),
        inArray(skillProofDocuments.reviewStatus, ['PENDING', 'APPROVED']),
      );
      await tx
        .update(skillProofDocuments)
        .set({ reviewStatus: 'WITHDRAWN' })
        .where(
          proof.reviewStatus === 'APPROVED'
            ? sameSkill
            : eq(skillProofDocuments.id, proofId),
        );
      const [backing] = await tx
        .select({ id: skillProofDocuments.id })
        .from(skillProofDocuments)
        .where(sameSkill)
        .limit(1);
      if (!backing) {
        await tx
          .delete(advisorSkills)
          .where(
            and(
              eq(advisorSkills.advisorId, proof.advisorId),
              eq(advisorSkills.skillId, proof.skillId),
            ),
          );
      }
      const [row] = await tx
        .select(ownColumns())
        .from(skillProofDocuments)
        .innerJoin(skills, eq(skills.id, skillProofDocuments.skillId))
        .where(eq(skillProofDocuments.id, proofId));
      return row;
    });
  }

  /**
   * Applies a review only while the document is still in a status that accepts one, so
   * two admins clicking approve at the same moment cannot both win and no review needs
   * a read-then-write lock. `false` means the row is gone or somebody reviewed first;
   * the service reads the row back to say which.
   */
  async review(
    proofId: string,
    acceptedStatuses: readonly SkillProofReviewStatus[],
    review: SkillProofReview,
  ): Promise<boolean> {
    const rows = await this.updateWhere(
      and(
        eq(skillProofDocuments.id, proofId),
        inArray(skillProofDocuments.reviewStatus, [...acceptedStatuses]),
      ) as SQL,
      review,
    );
    return rows.length > 0;
  }

  /** One shape for every admin-facing response, so the queue and a review agree. */
  private selectForAdmin(where: SQL | undefined) {
    return this.db
      .select({
        id: skillProofDocuments.id,
        advisorId: skillProofDocuments.advisorId,
        advisorDisplayName: user.displayName,
        skillId: skillProofDocuments.skillId,
        skillName: skillName(),
        objectKey: skillProofDocuments.objectKey,
        originalFileName: skillProofDocuments.originalFileName,
        reviewStatus: skillProofDocuments.reviewStatus,
        rejectionReason: skillProofDocuments.rejectionReason,
        reviewedByAdminId: skillProofDocuments.reviewedByAdminId,
        reviewedAt: skillProofDocuments.reviewedAt,
        createdAt: skillProofDocuments.createdAt,
      })
      .from(skillProofDocuments)
      .innerJoin(user, eq(user.id, skillProofDocuments.advisorId))
      .innerJoin(skills, eq(skills.id, skillProofDocuments.skillId))
      .where(where)
      .$dynamic();
  }

  /** The owner's shape: the skill name is joined, the submitter is not. */
  private selectForAdvisor(where: SQL | undefined) {
    return this.db
      .select(ownColumns())
      .from(skillProofDocuments)
      .innerJoin(skills, eq(skills.id, skillProofDocuments.skillId))
      .where(where)
      .$dynamic();
  }

  private queueWhere(query: SkillProofQueryDto): SQL<unknown> | undefined {
    return and(
      query.reviewStatus
        ? eq(skillProofDocuments.reviewStatus, query.reviewStatus)
        : undefined,
      query.advisorId
        ? eq(skillProofDocuments.advisorId, query.advisorId)
        : undefined,
    );
  }
}
