import { Module } from '@nestjs/common';
import { CollectionsEnabledGuard } from './guards/collections-enabled.guard';
import { CollectionController } from './collection.controller';
import { CollectionService } from './collection.service';
import { PageModule } from '../page/page.module';

@Module({
  imports: [PageModule],
  controllers: [CollectionController],
  providers: [CollectionsEnabledGuard, CollectionService],
  exports: [CollectionsEnabledGuard, CollectionService],
})
export class CollectionModule {}
