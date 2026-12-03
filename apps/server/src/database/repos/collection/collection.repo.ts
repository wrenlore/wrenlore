import { Injectable } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import type {
  InsertableCollection,
  InsertableCollectionEvent,
  InsertableCollectionProperty,
  InsertableCollectionPropertyOption,
  InsertableCollectionRecord,
  InsertableCollectionValue,
  InsertableCollectionView,
  InsertableCollectionImportStage,
} from '@wrenlore/db/types/entity.types';
import { KyselyDB, KyselyTransaction } from '@wrenlore/db/types/kysely.types';
import { dbOrTx } from '@wrenlore/db/utils';

@Injectable()
export class CollectionRepo {
  constructor(@InjectKysely() private readonly db: KyselyDB) {}

  findById(collectionId: string, trx?: KyselyTransaction, withLock = false) {
    let query = dbOrTx(this.db, trx)
      .selectFrom('collections')
      .selectAll()
      .where('id', '=', collectionId);
    // FOR NO KEY UPDATE serializes schema writers against each other while
    // remaining compatible with the FOR KEY SHARE lock PostgreSQL takes on
    // the collections row when a cell write inserts into collection_values.
    // FOR UPDATE here would cycle against the property lock held by the
    // same value write (deadlock 40P01).
    if (withLock && trx) query = query.forNoKeyUpdate();
    return query.executeTakeFirst();
  }

  findByPageId(pageId: string, trx?: KyselyTransaction) {
    return dbOrTx(this.db, trx)
      .selectFrom('collections')
      .selectAll()
      .where('pageId', '=', pageId)
      .executeTakeFirst();
  }

  insertCollection(data: InsertableCollection, trx: KyselyTransaction) {
    return trx
      .insertInto('collections')
      .values(data)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  insertRecord(data: InsertableCollectionRecord, trx: KyselyTransaction) {
    return trx
      .insertInto('collectionRecords')
      .values(data)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  findRecord(
    collectionId: string,
    pageId: string,
    trx?: KyselyTransaction,
    withLock = false,
  ) {
    let query = dbOrTx(this.db, trx)
      .selectFrom('collectionRecords')
      .selectAll()
      .where('collectionId', '=', collectionId)
      .where('pageId', '=', pageId);
    if (withLock && trx) query = query.forUpdate();
    return query.executeTakeFirst();
  }

  findRecordByPageId(pageId: string, trx?: KyselyTransaction) {
    return dbOrTx(this.db, trx)
      .selectFrom('collectionRecords')
      .selectAll()
      .where('pageId', '=', pageId)
      .executeTakeFirst();
  }

  listProperties(
    collectionId: string,
    includeArchived = false,
    trx?: KyselyTransaction,
  ) {
    let query = dbOrTx(this.db, trx)
      .selectFrom('collectionProperties')
      .selectAll()
      .where('collectionId', '=', collectionId)
      .orderBy('position', 'asc')
      .orderBy('id', 'asc');
    if (!includeArchived) query = query.where('archivedAt', 'is', null);
    return query.execute();
  }

  findProperty(propertyId: string, trx?: KyselyTransaction, withLock = false) {
    let query = dbOrTx(this.db, trx)
      .selectFrom('collectionProperties')
      .selectAll()
      .where('id', '=', propertyId);
    if (withLock && trx) query = query.forUpdate();
    return query.executeTakeFirst();
  }

  insertProperty(data: InsertableCollectionProperty, trx: KyselyTransaction) {
    return trx
      .insertInto('collectionProperties')
      .values(data)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  listOptions(propertyIds: string[], includeArchived = false) {
    if (propertyIds.length === 0) return Promise.resolve([]);
    let query = this.db
      .selectFrom('collectionPropertyOptions')
      .selectAll()
      .where('propertyId', 'in', propertyIds)
      .orderBy('position', 'asc')
      .orderBy('id', 'asc');
    if (!includeArchived) query = query.where('archivedAt', 'is', null);
    return query.execute();
  }

  findOption(optionId: string, trx?: KyselyTransaction, withLock = false) {
    let query = dbOrTx(this.db, trx)
      .selectFrom('collectionPropertyOptions')
      .selectAll()
      .where('id', '=', optionId);
    if (withLock && trx) query = query.forUpdate();
    return query.executeTakeFirst();
  }

  insertOption(
    data: InsertableCollectionPropertyOption,
    trx: KyselyTransaction,
  ) {
    return trx
      .insertInto('collectionPropertyOptions')
      .values(data)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  listViews(
    collectionId: string,
    includeArchived = false,
    trx?: KyselyTransaction,
  ) {
    let query = dbOrTx(this.db, trx)
      .selectFrom('collectionViews')
      .selectAll()
      .where('collectionId', '=', collectionId)
      .orderBy('position', 'asc')
      .orderBy('id', 'asc');
    if (!includeArchived) query = query.where('archivedAt', 'is', null);
    return query.execute();
  }

  findView(viewId: string, trx?: KyselyTransaction, withLock = false) {
    let query = dbOrTx(this.db, trx)
      .selectFrom('collectionViews')
      .selectAll()
      .where('id', '=', viewId);
    if (withLock && trx) query = query.forUpdate();
    return query.executeTakeFirst();
  }

  insertView(data: InsertableCollectionView, trx: KyselyTransaction) {
    return trx
      .insertInto('collectionViews')
      .values(data)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  findValue(
    recordPageId: string,
    propertyId: string,
    trx?: KyselyTransaction,
    withLock = false,
  ) {
    let query = dbOrTx(this.db, trx)
      .selectFrom('collectionValues')
      .selectAll()
      .where('recordPageId', '=', recordPageId)
      .where('propertyId', '=', propertyId);
    if (withLock && trx) query = query.forUpdate();
    return query.executeTakeFirst();
  }

  listValuesForRecord(recordPageId: string, trx?: KyselyTransaction) {
    return dbOrTx(this.db, trx)
      .selectFrom('collectionValues')
      .selectAll()
      .where('recordPageId', '=', recordPageId)
      .execute();
  }

  insertValue(data: InsertableCollectionValue, trx: KyselyTransaction) {
    return trx
      .insertInto('collectionValues')
      .values(data)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  appendEvent(data: InsertableCollectionEvent, trx: KyselyTransaction) {
    return trx
      .insertInto('collectionEvents')
      .values(data)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  listEvents(collectionId: string, limit: number) {
    return this.db
      .selectFrom('collectionEvents')
      .selectAll()
      .where('collectionId', '=', collectionId)
      .orderBy('createdAt', 'desc')
      .orderBy('id', 'desc')
      .limit(limit)
      .execute();
  }

  insertImportStage(
    data: InsertableCollectionImportStage,
    trx?: KyselyTransaction,
  ) {
    return dbOrTx(this.db, trx)
      .insertInto('collectionImportStages')
      .values(data)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  findImportStage(id: string, trx?: KyselyTransaction, withLock = false) {
    let query = dbOrTx(this.db, trx)
      .selectFrom('collectionImportStages')
      .selectAll()
      .where('id', '=', id);
    if (withLock && trx) query = query.forUpdate();
    return query.executeTakeFirst();
  }
}
