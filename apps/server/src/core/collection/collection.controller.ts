import {
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { InstanceSettingRepo } from '@wrenlore/db/repos/instance-setting/instance-setting.repo';

@UseGuards(JwtAuthGuard)
@Controller('collections')
export class CollectionController {
  constructor(private readonly settings: InstanceSettingRepo) {}

  @HttpCode(HttpStatus.OK)
  @Post('status')
  async status() {
    return { enabled: await this.settings.isCollectionsEnabled() };
  }
}
