/**
 * [INPUT]: Skill 目录、互动累计、下载事件和成员投票。
 * [OUTPUT]: readSkillExport 返回全目录与统计，readSkillExportStatistics 按成员范围返回统计。
 * [POS]: 批量导出按清单内的 Skill ID 汇总互动。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { PrismaService } from '../prisma/prisma.service';
import { catalogScope, readAssets, type CatalogViewer } from './asset-catalog';
import { portalAnalyticsDateKey, shiftPortalAnalyticsDateKey } from './portal-analytics-time';

export async function readSkillExport(db: PrismaService) {
  const skills = await readAssets(db, 'skill');
  const statistics = await statisticsForIds(db, skills.map(skill => String(skill.id)));
  return { skills, statistics };
}

export async function readSkillExportStatistics(db: PrismaService, viewer: NonNullable<CatalogViewer>) {
  const skills = await db.skill.findMany({
    where: catalogScope('skill', viewer),
    select: { id: true },
  });
  return statisticsForIds(db, skills.map(skill => skill.id));
}

async function statisticsForIds(db: PrismaService, ids: string[]) {
  const to = portalAnalyticsDateKey();
  const [totals, recent, votes] = await Promise.all([
    db.marketEngagement.findMany({
      where: { contentId: { in: ids } },
      select: { contentId: true, views: true, downloads: true, likes: true, dislikes: true },
    }),
    db.marketEngagementEvent.groupBy({
      by: ['contentId'],
      where: {
        contentId: { in: ids },
        assetType: { in: ['skill', 'unknown'] },
        action: { in: ['download', 'request:download'] },
        dateKey: { gte: shiftPortalAnalyticsDateKey(to, -29), lte: to },
      },
      _count: { _all: true },
    }),
    db.marketUserVote.findMany({
      where: { contentId: { in: ids }, vote: { in: ['like', 'dislike'] } },
      select: { contentId: true, userId: true, vote: true },
      orderBy: { userId: 'asc' },
    }),
  ]);

  const members = await db.member.findMany({
    where: { id: { in: [...new Set(votes.map(vote => vote.userId))] } },
    select: { id: true, name: true },
  });
  // 平台没有独立的工号字段。OAuth externalId 可以是 UUID 或 OpenID。
  const names = new Map(members.map(member => [member.id, member.name]));
  const cumulative = new Map(totals.map(row => [row.contentId, row]));
  const monthly = new Map(recent.map(row => [row.contentId, row._count._all]));
  const result = new Map(ids.map(id => {
    const total = cumulative.get(id);
    return [id, {
      views: total?.views ?? 0, likes: total?.likes ?? 0, dislikes: total?.dislikes ?? 0,
      downloads: total?.downloads ?? 0, downloads30d: monthly.get(id) ?? 0,
      likeUsers: [] as string[], dislikeUsers: [] as string[],
    }] as const;
  }));
  for (const vote of votes) {
    const row = result.get(vote.contentId);
    const name = names.get(vote.userId);
    if (row && name) (vote.vote === 'like' ? row.likeUsers : row.dislikeUsers).push(name);
  }
  return Object.fromEntries(result);
}
