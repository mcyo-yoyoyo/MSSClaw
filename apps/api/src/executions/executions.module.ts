/**
 * [INPUT]: 持久层提供成员会话、模型配置和对象存储。
 * [OUTPUT]: 向 NestJS 注册执行控制器与运行服务。
 * [POS]: 连接对话执行与 Skill 任务队列。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { SkillRunLauncher } from './skill-run-launcher';
import { SkillRunsController } from './skill-runs.controller';
import { SkillRunService } from '../skill-worker/skill-run.service';
import { Module } from '@nestjs/common';
import { ExecutionsController } from './executions.controller';
import { ExecutionsService } from './executions.service';
import { PersistenceModule } from '../persistence/persistence.module';

@Module({
  imports: [PersistenceModule],
  controllers: [ExecutionsController, SkillRunsController],
  providers: [ExecutionsService, SkillRunService, SkillRunLauncher],
})
export class ExecutionsModule {}
