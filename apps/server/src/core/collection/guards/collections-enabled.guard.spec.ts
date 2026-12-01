import { NotFoundException } from '@nestjs/common';
import { CollectionsEnabledGuard } from './collections-enabled.guard';

describe('CollectionsEnabledGuard', () => {
  const context = {
    switchToHttp: () => ({
      getRequest: () => ({ user: { workspace: { id: 'workspace-id' } } }),
    }),
  } as any;

  it('keeps the feature dark when the setting is disabled', async () => {
    const isCollectionsEnabled = jest.fn().mockResolvedValue(false);
    const guard = new CollectionsEnabledGuard({ isCollectionsEnabled } as any);
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(isCollectionsEnabled).toHaveBeenCalledWith('workspace-id');
  });

  it('admits requests only after the setting is enabled', async () => {
    const isCollectionsEnabled = jest.fn().mockResolvedValue(true);
    const guard = new CollectionsEnabledGuard({ isCollectionsEnabled } as any);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(isCollectionsEnabled).toHaveBeenCalledWith('workspace-id');
  });
});
