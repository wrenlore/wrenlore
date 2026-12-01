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

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const workspaceId = request.raw?.workspaceId ?? request.user?.workspace?.id;
    if (
      !workspaceId ||
      !(await this.settings.isCollectionsEnabled(workspaceId))
    ) {
      throw new NotFoundException(
        'Collections is not enabled in this workspace',
      );
    }
    return true;
  }
}
