import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { PersistenceService } from '../dist/persistence/persistence.service.js';
import { PrismaService } from '../dist/prisma/prisma.service.js';
import { ensureWorkspace } from '../dist/workspaces/workspace-setting.js';
import { replaceAssets } from '../dist/persistence/asset-catalog.js';
import { createTestDatabase } from './helpers/pgTestDatabase.mjs';

function assertAllFulfilled(results, label) {
  const rejected = results.filter((result) => result.status === 'rejected');
  assert.equal(
    rejected.length,
    0,
    `${label}: ${rejected.map((result) => String(result.reason)).join('\n')}`,
  );
}

async function withTemporaryDatabase(run) {
  const database = await createTestDatabase('market_engagement');
  const previousDatabaseUrl = process.env.DATABASE_URL;
  let prisma;

  try {
    process.env.DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.onModuleInit();
    await ensureWorkspace(prisma);
    const tool = (id) => ({ id, name: id, desc: '', category: 'external', author: 'test', published: true, icon: 'fa-cube', tags: [] });
    await replaceAssets(prisma, 'tool', [tool('tool-replay-concurrency'), tool('tool-rate-concurrency'), tool('tool-view-bucket'), tool('tool-other-bucket')]);

    await run({ prisma, service: new PersistenceService(prisma) });
  } finally {
    await prisma?.$disconnect().catch(() => undefined);
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    await database.drop();
  }
}

test('engagement writes remain idempotent and rate limited under concurrency', async () => {
  await withTemporaryDatabase(async ({ prisma, service }) => {
    const replayInput = {
      action: 'view',
      userId: '',
      eventId: 'event-replay-concurrency-0001',
      visitorId: '00000000-0000-4000-8000-000000000001',
    };
    const replayResults = await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        service.mutateMarketEngagement(
          'ws-sqlite-concurrency',
          'tool-replay-concurrency',
          replayInput,
        ),
      ),
    );

    assertAllFulfilled(replayResults, '20-way duplicate event writes must all settle');
    const replayMetric = await prisma.marketEngagement.findUniqueOrThrow({
      where: { contentId: 'tool-replay-concurrency' },
    });
    assert.equal(replayMetric.views, 1);
    assert.equal(
      await prisma.marketEngagementEvent.count({
        where: {
          eventId: replayInput.eventId,
        },
      }),
      1,
    );

    const rateResults = await Promise.allSettled(
      Array.from({ length: 65 }, (_, index) =>
        service.mutateMarketEngagement(
          'ws-sqlite-concurrency',
          'tool-rate-concurrency',
          {
            action: 'view',
            userId: '',
            eventId: `event-rate-concurrency-${String(index).padStart(3, '0')}`,
            visitorId: '00000000-0000-4000-8000-000000000002',
          },
        ),
      ),
    );

    assertAllFulfilled(rateResults, '65-way visitor burst must all settle');
    const rateMetric = await prisma.marketEngagement.findUniqueOrThrow({
      where: { contentId: 'tool-rate-concurrency' },
    });
    // 浏览按「访客 + 内容」每分钟最多 10 次
    assert.equal(rateMetric.views, 10);
    assert.equal(
      await prisma.marketEngagementEvent.count({
        where: {
          contentId: 'tool-rate-concurrency',
        },
      }),
      10,
    );
  });
});

test('views use their own bucket and survive a visitor whose other actions hit the caps', async () => {
  await withTemporaryDatabase(async ({ prisma, service }) => {
    const workspaceId = 'ws-view-bucket';
    const visitorId = '00000000-0000-4000-8000-000000000003';
    const visitorHash = createHash('sha256').update(`${workspaceId}:market-engagement:guest:${visitorId}`).digest('hex');
    const now = new Date();
    const dateKey = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
    // 该访客当天已有 500 条、且本分钟内有 60 条非浏览行为：两道总量上限都已触顶
    await prisma.marketEngagementEvent.createMany({
      data: Array.from({ length: 500 }, (_, index) => ({
        eventId: `seed-other-${String(index).padStart(4, '0')}`,
        contentId: 'tool-other-bucket',
        action: 'redirect',
        assetType: 'tool',
        dateKey,
        visitorHash,
        visitorType: 'guest',
        occurredAt: index < 60 ? now : new Date(now.getTime() - 3_600_000),
      })),
    });

    const view = (index) => service.mutateMarketEngagement(workspaceId, 'tool-view-bucket', {
      action: 'detail', userId: '', visitorId, assetType: 'tool', eventId: `event-view-bucket-${String(index).padStart(3, '0')}`,
    });
    await view(0);
    assert.equal((await prisma.marketEngagement.findUniqueOrThrow({ where: { contentId: 'tool-view-bucket' } })).views, 1,
      '其他行为触顶不能挤掉浏览');

    // 反向：浏览不占用其他行为的额度
    const freshVisitor = '00000000-0000-4000-8000-000000000004';
    for (let index = 0; index < 10; index++) {
      await service.mutateMarketEngagement(workspaceId, `tool-view-bucket`, {
        action: 'detail', userId: '', visitorId: freshVisitor, assetType: 'tool', eventId: `event-fresh-view-${String(index).padStart(3, '0')}`,
      });
    }
    await service.mutateMarketEngagement(workspaceId, 'tool-other-bucket', {
      action: 'redirect', userId: '', visitorId: freshVisitor, assetType: 'tool', eventId: 'event-fresh-redirect-001',
    });
    assert.equal(await prisma.marketEngagementEvent.count({ where: { eventId: 'event-fresh-redirect-001', action: 'redirect' } }), 1);
  });
});
