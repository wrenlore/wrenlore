import { NotFoundException } from '@nestjs/common';
import { CollectionsEnabledGuard } from './collections-enabled.guard';

describe('CollectionsEnabledGuard', () => {
  it('keeps the feature dark when the setting is disabled', async () => {
    const guard = new CollectionsEnabledGuard({
      isCollectionsEnabled: jest.fn().mockResolvedValue(false),
    } as any);
    await expect(guard.canActivate({} as any)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('admits requests only after the setting is enabled', async () => {
    const guard = new CollectionsEnabledGuard({
      isCollectionsEnabled: jest.fn().mockResolvedValue(true),
    } as any);
    await expect(guard.canActivate({} as any)).resolves.toBe(true);
  });
});
