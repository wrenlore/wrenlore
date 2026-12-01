import { Injectable } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { sql } from 'kysely';
import { KyselyDB } from '@wrenlore/db/types/kysely.types';

export const MFA_POLICY_SETTING_KEY = 'mfa_policy';
export const COLLECTIONS_ENABLED_SETTING_KEY = 'collections.enabled';

export type MfaPolicy = {
  requireForLocalAccounts: boolean;
};

export const DEFAULT_MFA_POLICY: MfaPolicy = {
  requireForLocalAccounts: false,
};

@Injectable()
export class InstanceSettingRepo {
  constructor(@InjectKysely() private readonly db: KyselyDB) {}

  async getMfaPolicy(): Promise<MfaPolicy> {
    const row = await this.db
      .selectFrom('instanceSettings')
      .select('value')
      .where('key', '=', MFA_POLICY_SETTING_KEY)
      .executeTakeFirst();

    return {
      requireForLocalAccounts:
        row?.value?.['enabled'] !== false &&
        row?.value?.['requireForLocalAccounts'] === true,
    };
  }

  async isLocalMfaRequired(): Promise<boolean> {
    const policy = await this.getMfaPolicy();
    return policy.requireForLocalAccounts;
  }

  async setMfaPolicy(policy: MfaPolicy) {
    return this.db
      .insertInto('instanceSettings')
      .values({
        key: MFA_POLICY_SETTING_KEY,
        value: policy,
      })
      .onConflict((oc) =>
        oc.column('key').doUpdateSet({
          value: sql`excluded.value`,
          updatedAt: new Date(),
        }),
      )
      .returningAll()
      .executeTakeFirst();
  }

  async isCollectionsEnabled(): Promise<boolean> {
    const row = await this.db
      .selectFrom('instanceSettings')
      .select('value')
      .where('key', '=', COLLECTIONS_ENABLED_SETTING_KEY)
      .executeTakeFirst();

    return row?.value?.['enabled'] === true;
  }

  async setCollectionsEnabled(enabled: boolean) {
    return this.db
      .insertInto('instanceSettings')
      .values({
        key: COLLECTIONS_ENABLED_SETTING_KEY,
        value: { enabled },
      })
      .onConflict((oc) =>
        oc.column('key').doUpdateSet({
          value: sql`excluded.value`,
          updatedAt: new Date(),
        }),
      )
      .returningAll()
      .executeTakeFirst();
  }
}
