import { InstanceSettingRepo } from './instance-setting.repo';

describe('InstanceSettingRepo Collections scope', () => {
  it('reads the feature flag from the current workspace key', async () => {
    const query = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      executeTakeFirst: jest
        .fn()
        .mockResolvedValue({ value: { enabled: true } }),
    };
    const db = { selectFrom: jest.fn().mockReturnValue(query) };
    const repo = new InstanceSettingRepo(db as any);

    await expect(repo.isCollectionsEnabled('workspace-a')).resolves.toBe(true);
    expect(query.where).toHaveBeenCalledWith(
      'key',
      '=',
      'collections.enabled:workspace-a',
    );
  });

  it('writes one independent key per workspace', async () => {
    const insert = {
      values: jest.fn().mockReturnThis(),
      onConflict: jest.fn().mockImplementation((callback) => {
        callback({
          column: () => ({
            doUpdateSet: () => undefined,
          }),
        });
        return insert;
      }),
      returningAll: jest.fn().mockReturnThis(),
      executeTakeFirst: jest.fn().mockResolvedValue(undefined),
    };
    const db = { insertInto: jest.fn().mockReturnValue(insert) };
    const repo = new InstanceSettingRepo(db as any);

    await repo.setCollectionsEnabled('workspace-b', true);
    expect(insert.values).toHaveBeenCalledWith({
      key: 'collections.enabled:workspace-b',
      value: { enabled: true },
    });
  });
});
