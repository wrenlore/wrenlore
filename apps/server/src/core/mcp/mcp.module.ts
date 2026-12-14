import { Module } from '@nestjs/common';
import { AgentTokenModule } from '../agent-tokens/agent-token.module';
import { AgentTokenController } from '../agent-tokens/agent-token.controller';
import { SpaceModule } from '../space/space.module';
import { PageModule } from '../page/page.module';
import { SearchModule } from '../search/search.module';
import { CommentModule } from '../comment/comment.module';
import { CollaborationModule } from '../../collaboration/collaboration.module';
import { AgentOperationsService } from './agent-operations.service';
import { AgentApiController, McpController } from './mcp.controller';
import { CollectionModule } from '../collection/collection.module';

@Module({
  imports: [
    AgentTokenModule,
    SpaceModule,
    PageModule,
    SearchModule,
    CommentModule,
    CollaborationModule,
    CollectionModule,
  ],
  controllers: [AgentTokenController, McpController, AgentApiController],
  providers: [AgentOperationsService],
})
export class McpModule {}
