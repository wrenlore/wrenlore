import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InstanceSettingRepo } from '@wrenlore/db/repos/instance-setting/instance-setting.repo';

@Injectable()
export class CollectionsEnabledGuard implements CanActivate {
  constructor(private readonly settings: InstanceSettingRepo) {}

  async canActivate(_context: ExecutionContext): Promise<boolean> {
    if (!(await this.settings.isCollectionsEnabled())) {
      throw new NotFoundException(
        'Collections is not enabled on this instance',
      );
    }
    return true;
  }
}
