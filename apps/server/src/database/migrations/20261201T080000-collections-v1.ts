import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .alterTable('pages')
    .addColumn('kind', 'varchar(32)', (col) =>
      col.notNull().defaultTo('document'),
    )
    .addColumn('collection_search_text', 'text')
    .execute();

  await sql`
    CREATE OR REPLACE FUNCTION pages_tsvector_trigger() RETURNS trigger AS $$
      begin
        new.tsv :=
          setweight(to_tsvector('english', f_unaccent(coalesce(new.title, ''))), 'A') ||
          setweight(to_tsvector('english', f_unaccent(substring(coalesce(new.text_content, ''), 1, 1000000))), 'B') ||
          setweight(to_tsvector('english', f_unaccent(substring(coalesce(new.collection_search_text, ''), 1, 1000000))), 'B');
        return new;
      end
    $$ LANGUAGE plpgsql;
  `.execute(db);

  await db.schema
    .alterTable('pages')
    .addCheckConstraint(
      'pages_kind_check',
      sql`kind in ('document', 'collection', 'collection_record')`,
    )
    .execute();

  await db.schema
    .createIndex('pages_tree_kind_position_idx')
    .on('pages')
    .columns(['space_id', 'parent_page_id', 'kind', 'position', 'id'])
    .execute();

  await db.schema
    .createTable('collections')
    .addColumn('id', 'uuid', (col) =>
      col.primaryKey().defaultTo(sql`gen_uuid_v7()`),
    )
    .addColumn('page_id', 'uuid', (col) =>
      col.notNull().unique().references('pages.id').onDelete('cascade'),
    )
    .addColumn('workspace_id', 'uuid', (col) =>
      col.notNull().references('workspaces.id').onDelete('cascade'),
    )
    .addColumn('space_id', 'uuid', (col) =>
      col.notNull().references('spaces.id').onDelete('cascade'),
    )
    .addColumn('schema_revision', 'bigint', (col) => col.notNull().defaultTo(1))
    .addColumn('created_by_id', 'uuid', (col) =>
      col.references('users.id').onDelete('set null'),
    )
    .addColumn('created_at', 'timestamptz', (col) =>
      col.notNull().defaultTo(sql`now()`),
    )
    .addColumn('updated_at', 'timestamptz', (col) =>
      col.notNull().defaultTo(sql`now()`),
    )
    .addColumn('archived_at', 'timestamptz')
    .addCheckConstraint(
      'collections_schema_revision_positive',
      sql`schema_revision > 0`,
    )
    .execute();

  await db.schema
    .createIndex('collections_scope_archive_idx')
    .on('collections')
    .columns(['workspace_id', 'space_id', 'archived_at'])
    .execute();

  await db.schema
    .createTable('collection_records')
    .addColumn('collection_id', 'uuid', (col) =>
      col.notNull().references('collections.id').onDelete('cascade'),
    )
    .addColumn('page_id', 'uuid', (col) =>
      col.notNull().unique().references('pages.id').onDelete('cascade'),
    )
    .addColumn('position', 'varchar', (col) => col.notNull())
    .addColumn('title_revision', 'bigint', (col) => col.notNull().defaultTo(0))
    .addColumn('created_by_id', 'uuid', (col) =>
      col.references('users.id').onDelete('set null'),
    )
    .addColumn('created_at', 'timestamptz', (col) =>
      col.notNull().defaultTo(sql`now()`),
    )
    .addColumn('updated_at', 'timestamptz', (col) =>
      col.notNull().defaultTo(sql`now()`),
    )
    .addPrimaryKeyConstraint('collection_records_pkey', [
      'collection_id',
      'page_id',
    ])
    .addCheckConstraint(
      'collection_records_title_revision_nonnegative',
      sql`title_revision >= 0`,
    )
    .execute();

  await db.schema
    .createIndex('collection_records_position_idx')
    .on('collection_records')
    .columns(['collection_id', 'position', 'page_id'])
    .execute();
  await db.schema
    .createIndex('collection_records_updated_idx')
    .on('collection_records')
    .columns(['collection_id', 'updated_at', 'page_id'])
    .execute();

  await db.schema
    .createTable('collection_properties')
    .addColumn('id', 'uuid', (col) =>
      col.primaryKey().defaultTo(sql`gen_uuid_v7()`),
    )
    .addColumn('collection_id', 'uuid', (col) =>
      col.notNull().references('collections.id').onDelete('cascade'),
    )
    .addColumn('name', 'varchar(255)', (col) => col.notNull())
    .addColumn('type', 'varchar(24)', (col) => col.notNull())
    .addColumn('position', 'varchar', (col) => col.notNull())
    .addColumn('config', 'jsonb', (col) =>
      col.notNull().defaultTo(sql`'{}'::jsonb`),
    )
    .addColumn('revision', 'bigint', (col) => col.notNull().defaultTo(1))
    .addColumn('created_by_id', 'uuid', (col) =>
      col.references('users.id').onDelete('set null'),
    )
    .addColumn('updated_by_id', 'uuid', (col) =>
      col.references('users.id').onDelete('set null'),
    )
    .addColumn('created_at', 'timestamptz', (col) =>
      col.notNull().defaultTo(sql`now()`),
    )
    .addColumn('updated_at', 'timestamptz', (col) =>
      col.notNull().defaultTo(sql`now()`),
    )
    .addColumn('archived_at', 'timestamptz')
    .addUniqueConstraint('collection_properties_collection_id_id_unique', [
      'collection_id',
      'id',
    ])
    .addCheckConstraint(
      'collection_properties_type_check',
      sql`type in ('text', 'number', 'select', 'status', 'date', 'person')`,
    )
    .addCheckConstraint(
      'collection_properties_revision_positive',
      sql`revision > 0`,
    )
    .execute();

  await db.schema
    .createIndex('collection_properties_order_idx')
    .on('collection_properties')
    .columns(['collection_id', 'archived_at', 'position', 'id'])
    .execute();
  await db.schema;
  await sql`
    create unique index collection_properties_active_name_unique
    on collection_properties (collection_id, lower(name))
    where archived_at is null
  `.execute(db);

  await db.schema
    .createTable('collection_property_options')
    .addColumn('id', 'uuid', (col) =>
      col.primaryKey().defaultTo(sql`gen_uuid_v7()`),
    )
    .addColumn('property_id', 'uuid', (col) =>
      col.notNull().references('collection_properties.id').onDelete('cascade'),
    )
    .addColumn('name', 'varchar(255)', (col) => col.notNull())
    .addColumn('color', 'varchar(32)', (col) => col.notNull().defaultTo('gray'))
    .addColumn('position', 'varchar', (col) => col.notNull())
    .addColumn('status_group', 'varchar(24)')
    .addColumn('revision', 'bigint', (col) => col.notNull().defaultTo(1))
    .addColumn('created_at', 'timestamptz', (col) =>
      col.notNull().defaultTo(sql`now()`),
    )
    .addColumn('updated_at', 'timestamptz', (col) =>
      col.notNull().defaultTo(sql`now()`),
    )
    .addColumn('archived_at', 'timestamptz')
    .addUniqueConstraint('collection_property_options_property_id_id_unique', [
      'property_id',
      'id',
    ])
    .addCheckConstraint(
      'collection_property_options_status_group_check',
      sql`status_group is null or status_group in ('not_started', 'in_progress', 'complete')`,
    )
    .addCheckConstraint(
      'collection_property_options_revision_positive',
      sql`revision > 0`,
    )
    .execute();

  await db.schema
    .createIndex('collection_property_options_order_idx')
    .on('collection_property_options')
    .columns(['property_id', 'archived_at', 'position', 'id'])
    .execute();
  await sql`
    create unique index collection_property_options_active_name_unique
    on collection_property_options (property_id, lower(name))
    where archived_at is null
  `.execute(db);

  await db.schema
    .createTable('collection_values')
    .addColumn('id', 'uuid', (col) =>
      col.primaryKey().defaultTo(sql`gen_uuid_v7()`),
    )
    .addColumn('collection_id', 'uuid', (col) =>
      col.notNull().references('collections.id').onDelete('cascade'),
    )
    .addColumn('record_page_id', 'uuid', (col) => col.notNull())
    .addColumn('property_id', 'uuid', (col) => col.notNull())
    .addColumn('value_type', 'varchar(24)', (col) => col.notNull())
    .addColumn('is_set', 'boolean', (col) => col.notNull())
    .addColumn('text_value', 'text')
    .addColumn('number_value', 'numeric')
    .addColumn('date_value', 'date')
    .addColumn('option_id', 'uuid')
    .addColumn('person_user_id', 'uuid', (col) =>
      // Users are soft-deleted in normal operation. A hard delete only happens
      // as part of destructive workspace cleanup, where retaining an invalid
      // `is_set` person cell would violate the typed payload invariant.
      col.references('users.id').onDelete('cascade'),
    )
    .addColumn('revision', 'bigint', (col) => col.notNull())
    .addColumn('updated_by_id', 'uuid', (col) =>
      col.references('users.id').onDelete('set null'),
    )
    .addColumn('agent_name', 'varchar(255)')
    .addColumn('created_at', 'timestamptz', (col) =>
      col.notNull().defaultTo(sql`now()`),
    )
    .addColumn('updated_at', 'timestamptz', (col) =>
      col.notNull().defaultTo(sql`now()`),
    )
    .addUniqueConstraint('collection_values_record_property_unique', [
      'record_page_id',
      'property_id',
    ])
    .addForeignKeyConstraint(
      'collection_values_record_fk',
      ['collection_id', 'record_page_id'],
      'collection_records',
      ['collection_id', 'page_id'],
      (cb) => cb.onDelete('cascade'),
    )
    .addForeignKeyConstraint(
      'collection_values_property_fk',
      ['collection_id', 'property_id'],
      'collection_properties',
      ['collection_id', 'id'],
      (cb) => cb.onDelete('cascade'),
    )
    .addForeignKeyConstraint(
      'collection_values_option_fk',
      ['property_id', 'option_id'],
      'collection_property_options',
      ['property_id', 'id'],
      (cb) => cb.onDelete('restrict'),
    )
    .addCheckConstraint(
      'collection_values_type_check',
      sql`value_type in ('text', 'number', 'select', 'status', 'date', 'person')`,
    )
    .addCheckConstraint(
      'collection_values_revision_positive',
      sql`revision > 0`,
    )
    .addCheckConstraint(
      'collection_values_typed_payload_check',
      sql`
        (
          is_set = false
          and text_value is null
          and number_value is null
          and date_value is null
          and option_id is null
          and person_user_id is null
        )
        or
        (
          is_set = true
          and case value_type
            when 'text' then text_value is not null and number_value is null and date_value is null and option_id is null and person_user_id is null
            when 'number' then text_value is null and number_value is not null and date_value is null and option_id is null and person_user_id is null
            when 'date' then text_value is null and number_value is null and date_value is not null and option_id is null and person_user_id is null
            when 'select' then text_value is null and number_value is null and date_value is null and option_id is not null and person_user_id is null
            when 'status' then text_value is null and number_value is null and date_value is null and option_id is not null and person_user_id is null
            when 'person' then text_value is null and number_value is null and date_value is null and option_id is null and person_user_id is not null
            else false
          end
        )
      `,
    )
    .execute();

  await db.schema
    .createIndex('collection_values_number_idx')
    .on('collection_values')
    .columns(['property_id', 'number_value', 'record_page_id'])
    .where(sql<boolean>`is_set and number_value is not null`)
    .execute();
  await db.schema
    .createIndex('collection_values_date_idx')
    .on('collection_values')
    .columns(['property_id', 'date_value', 'record_page_id'])
    .where(sql<boolean>`is_set and date_value is not null`)
    .execute();
  await db.schema
    .createIndex('collection_values_option_idx')
    .on('collection_values')
    .columns(['property_id', 'option_id', 'record_page_id'])
    .where(sql<boolean>`is_set and option_id is not null`)
    .execute();
  await db.schema
    .createIndex('collection_values_person_idx')
    .on('collection_values')
    .columns(['property_id', 'person_user_id', 'record_page_id'])
    .where(sql<boolean>`is_set and person_user_id is not null`)
    .execute();

  await db.schema
    .createTable('collection_views')
    .addColumn('id', 'uuid', (col) =>
      col.primaryKey().defaultTo(sql`gen_uuid_v7()`),
    )
    .addColumn('collection_id', 'uuid', (col) =>
      col.notNull().references('collections.id').onDelete('cascade'),
    )
    .addColumn('name', 'varchar(255)', (col) => col.notNull())
    .addColumn('layout', 'varchar(24)', (col) =>
      col.notNull().defaultTo('table'),
    )
    .addColumn('definition_version', 'integer', (col) =>
      col.notNull().defaultTo(1),
    )
    .addColumn('position', 'varchar', (col) => col.notNull())
    .addColumn('visible_columns', 'jsonb', (col) =>
      col.notNull().defaultTo(sql`'[{"kind":"title"}]'::jsonb`),
    )
    .addColumn('column_config', 'jsonb', (col) =>
      col.notNull().defaultTo(sql`'{}'::jsonb`),
    )
    .addColumn('layout_config', 'jsonb', (col) =>
      col.notNull().defaultTo(sql`'{}'::jsonb`),
    )
    .addColumn('filter_ast', 'jsonb', (col) =>
      col.notNull().defaultTo(sql`'[]'::jsonb`),
    )
    .addColumn('sort_ast', 'jsonb', (col) =>
      col.notNull().defaultTo(sql`'[]'::jsonb`),
    )
    .addColumn('group_property_id', 'uuid', (col) =>
      col.references('collection_properties.id').onDelete('set null'),
    )
    .addColumn('revision', 'bigint', (col) => col.notNull().defaultTo(1))
    .addColumn('created_by_id', 'uuid', (col) =>
      col.references('users.id').onDelete('set null'),
    )
    .addColumn('updated_by_id', 'uuid', (col) =>
      col.references('users.id').onDelete('set null'),
    )
    .addColumn('created_at', 'timestamptz', (col) =>
      col.notNull().defaultTo(sql`now()`),
    )
    .addColumn('updated_at', 'timestamptz', (col) =>
      col.notNull().defaultTo(sql`now()`),
    )
    .addColumn('archived_at', 'timestamptz')
    .addCheckConstraint('collection_views_layout_check', sql`layout = 'table'`)
    .addCheckConstraint(
      'collection_views_definition_version_positive',
      sql`definition_version > 0`,
    )
    .addCheckConstraint('collection_views_revision_positive', sql`revision > 0`)
    .execute();

  await db.schema
    .createIndex('collection_views_order_idx')
    .on('collection_views')
    .columns(['collection_id', 'archived_at', 'position', 'id'])
    .execute();

  await db.schema
    .createTable('collection_events')
    .addColumn('id', 'uuid', (col) =>
      col.primaryKey().defaultTo(sql`gen_uuid_v7()`),
    )
    .addColumn('collection_id', 'uuid', (col) =>
      col.notNull().references('collections.id').onDelete('cascade'),
    )
    .addColumn('record_page_id', 'uuid', (col) =>
      col.references('pages.id').onDelete('set null'),
    )
    .addColumn('property_id', 'uuid', (col) =>
      col.references('collection_properties.id').onDelete('set null'),
    )
    .addColumn('view_id', 'uuid', (col) =>
      col.references('collection_views.id').onDelete('set null'),
    )
    .addColumn('actor_id', 'uuid', (col) =>
      col.references('users.id').onDelete('set null'),
    )
    .addColumn('actor_type', 'varchar(32)', (col) => col.notNull())
    .addColumn('agent_name', 'varchar(255)')
    .addColumn('operation', 'varchar(64)', (col) => col.notNull())
    .addColumn('base_revision', 'bigint')
    .addColumn('committed_revision', 'bigint')
    .addColumn('before_value', 'jsonb')
    .addColumn('after_value', 'jsonb')
    .addColumn('request_key', 'varchar(255)')
    .addColumn('created_at', 'timestamptz', (col) =>
      col.notNull().defaultTo(sql`now()`),
    )
    .execute();

  await db.schema
    .createIndex('collection_events_collection_time_idx')
    .on('collection_events')
    .columns(['collection_id', 'created_at', 'id'])
    .execute();
  await db.schema
    .createIndex('collection_events_record_time_idx')
    .on('collection_events')
    .columns(['record_page_id', 'created_at', 'id'])
    .execute();
  await db.schema
    .createIndex('collection_events_property_record_idx')
    .on('collection_events')
    .columns(['property_id', 'record_page_id', 'created_at'])
    .execute();

  await db.schema
    .createTable('collection_import_stages')
    .addColumn('id', 'uuid', (col) =>
      col.primaryKey().defaultTo(sql`gen_uuid_v7()`),
    )
    .addColumn('collection_id', 'uuid', (col) =>
      col.references('collections.id').onDelete('cascade'),
    )
    .addColumn('source_type', 'varchar(24)', (col) => col.notNull())
    .addColumn('expected_schema_revision', 'bigint', (col) => col.notNull())
    .addColumn('source_payload', 'jsonb', (col) => col.notNull())
    .addColumn('preview', 'jsonb', (col) => col.notNull())
    .addColumn('status', 'varchar(24)', (col) =>
      col.notNull().defaultTo('pending'),
    )
    .addColumn('created_by_id', 'uuid', (col) =>
      col.references('users.id').onDelete('set null'),
    )
    .addColumn('created_at', 'timestamptz', (col) =>
      col.notNull().defaultTo(sql`now()`),
    )
    .addColumn('committed_at', 'timestamptz')
    .addCheckConstraint(
      'collection_import_stages_source_type_check',
      sql`source_type in ('csv', 'canonical')`,
    )
    .addCheckConstraint(
      'collection_import_stages_status_check',
      sql`status in ('pending', 'committed')`,
    )
    .execute();

  await db.schema
    .createIndex('collection_import_stages_collection_idx')
    .on('collection_import_stages')
    .columns(['collection_id', 'created_at'])
    .execute();

  await db
    .insertInto('instance_settings')
    .values({ key: 'collections.enabled', value: { enabled: false } })
    .onConflict((oc) => oc.column('key').doNothing())
    .execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db
    .deleteFrom('instance_settings')
    .where('key', '=', 'collections.enabled')
    .execute();
  await db.schema.dropTable('collection_events').ifExists().execute();
  await db.schema.dropTable('collection_import_stages').ifExists().execute();
  await db.schema.dropTable('collection_views').ifExists().execute();
  await db.schema.dropTable('collection_values').ifExists().execute();
  await db.schema.dropTable('collection_property_options').ifExists().execute();
  await db.schema.dropTable('collection_properties').ifExists().execute();
  await db.schema.dropTable('collection_records').ifExists().execute();
  await db.schema.dropTable('collections').ifExists().execute();
  await db.schema
    .dropIndex('pages_tree_kind_position_idx')
    .ifExists()
    .execute();
  await db.schema
    .alterTable('pages')
    .dropConstraint('pages_kind_check')
    .execute();
  await sql`
    CREATE OR REPLACE FUNCTION pages_tsvector_trigger() RETURNS trigger AS $$
      begin
        new.tsv :=
          setweight(to_tsvector('english', f_unaccent(coalesce(new.title, ''))), 'A') ||
          setweight(to_tsvector('english', f_unaccent(substring(coalesce(new.text_content, ''), 1, 1000000))), 'B');
        return new;
      end
    $$ LANGUAGE plpgsql;
  `.execute(db);
  await db.schema
    .alterTable('pages')
    .dropColumn('collection_search_text')
    .execute();
  await db.schema.alterTable('pages').dropColumn('kind').execute();
}
