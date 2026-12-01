import { Module } from '@nestjs/common';
import { CollectionsEnabledGuard } from './guards/collections-enabled.guard';
import { CollectionController } from './collection.controller';

@Module({
  controllers: [CollectionController],
  providers: [CollectionsEnabledGuard],
  exports: [CollectionsEnabledGuard],
})
export class CollectionModule {}
