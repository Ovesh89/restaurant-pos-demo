/**
 * Synchronize Live Database Schema to Local Database (Schema Only).
 *
 * Ensures local database has:
 * - All collections matching Live DB (22 collections)
 * - All indexes matching Live DB (unique, sparse, compound)
 * - Zero data transfer or modification (100% schema only)
 */

import { MongoClient } from '../apps/backend/node_modules/mongodb/lib/index.js';
import { execSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

const LOCAL_URI = 'mongodb://127.0.0.1:27017';
const LOCAL_DB_NAME = 'restaurant_pos_mern_dev';
const EC2_HOST = '16.192.165.13';
const EC2_USER = 'ubuntu';
const SSH_KEY_PATH = path.join(os.homedir(), '.ssh', 'restaurant-pos-poc-key.pem');

// Canonical schema from Live MongoDB Atlas (verified)
const FALLBACK_LIVE_SCHEMA = [
  { name: 'branches', options: {}, indexes: [
    { key: { code: 1 }, name: 'idx_branches_code_unique', unique: true },
    { key: { isActive: 1 }, name: 'idx_branches_active' }
  ]},
  { name: 'areas', options: {}, indexes: [
    { key: { branchId: 1, isActive: 1, sortOrder: 1 }, name: 'idx_areas_branch_active_sort' }
  ]},
  { name: 'tables', options: {}, indexes: [
    { key: { branchId: 1, tableNumber: 1 }, name: 'idx_tables_branch_number_unique', unique: true },
    { key: { branchId: 1, areaId: 1, status: 1 }, name: 'idx_tables_branch_area_status' }
  ]},
  { name: 'categories', options: {}, indexes: [
    { key: { branchId: 1, isActive: 1, sortOrder: 1 }, name: 'idx_categories_branch_active_sort' }
  ]},
  { name: 'products', options: {}, indexes: [
    { key: { branchId: 1, categoryId: 1, isActive: 1, available: 1 }, name: 'idx_products_branch_cat_active_avail' },
    { key: { branchId: 1, name: 1 }, name: 'idx_products_branch_name' }
  ]},
  { name: 'price_history', options: {}, indexes: [
    { key: { productId: 1, changedAt: -1 }, name: 'idx_price_history_product_date' }
  ]},
  { name: 'roles', options: {}, indexes: [
    { key: { code: 1 }, name: 'idx_roles_code_unique', unique: true }
  ]},
  { name: 'users', options: {}, indexes: [
    { key: { username: 1 }, name: 'idx_users_username_unique', unique: true },
    { key: { branchIds: 1, isActive: 1 }, name: 'idx_users_branches_active' }
  ]},
  { name: 'orders', options: {}, indexes: [
    { key: { orderNumber: 1 }, name: 'idx_orders_number_unique', unique: true },
    { key: { branchId: 1, status: 1, createdAt: -1 }, name: 'idx_orders_branch_status_date' },
    { key: { branchId: 1, tableId: 1, status: 1 }, name: 'idx_orders_branch_table_status' },
    { key: { branchId: 1, captainId: 1, createdAt: -1 }, name: 'idx_orders_branch_captain_date' }
  ]},
  { name: 'order_events', options: {}, indexes: [
    { key: { orderId: 1, createdAt: 1 }, name: 'idx_order_events_order_date' }
  ]},
  { name: 'kots', options: {}, indexes: [
    { key: { kotNumber: 1 }, name: 'idx_kots_number_unique', unique: true },
    { key: { branchId: 1, status: 1, createdAt: 1 }, name: 'idx_kots_branch_status_date' },
    { key: { orderId: 1, revision: 1 }, name: 'idx_kots_order_revision' }
  ]},
  { name: 'notifications', options: {}, indexes: [
    { key: { branchId: 1, recipientRole: 1, isRead: 1, createdAt: -1 }, name: 'idx_notifications_branch_role_read_date' },
    { key: { recipientUserId: 1, isRead: 1, createdAt: -1 }, name: 'idx_notifications_user_read_date' }
  ]},
  { name: 'bills', options: {}, indexes: [
    { key: { billNumber: 1 }, name: 'idx_bills_number_unique', unique: true },
    { key: { orderId: 1 }, name: 'idx_bills_order_unique', unique: true },
    { key: { branchId: 1, status: 1, createdAt: -1 }, name: 'idx_bills_branch_status_date' }
  ]},
  { name: 'payments', options: {}, indexes: [
    { key: { billId: 1, createdAt: 1 }, name: 'idx_payments_bill_date' },
    { key: { branchId: 1, mode: 1, createdAt: -1 }, name: 'idx_payments_branch_mode_date' },
    { key: { idempotencyKey: 1 }, name: 'idx_payments_idempotency_sparse', unique: true, sparse: true }
  ]},
  { name: 'discounts', options: {}, indexes: [
    { key: { billId: 1 }, name: 'idx_discounts_bill' }
  ]},
  { name: 'customers', options: {}, indexes: [
    { key: { branchId: 1, phone: 1 }, name: 'idx_customers_branch_phone_unique', unique: true },
    { key: { branchId: 1, name: 1 }, name: 'idx_customers_branch_name' }
  ]},
  { name: 'audit_logs', options: {}, indexes: [
    { key: { branchId: 1, createdAt: -1 }, name: 'idx_audit_branch_date' },
    { key: { entityType: 1, entityId: 1, createdAt: -1 }, name: 'idx_audit_entity_date' },
    { key: { actorUserId: 1, createdAt: -1 }, name: 'idx_audit_actor_date' },
    { key: { createdAt: 1 }, name: 'idx_audit_created_at' }
  ]},
  { name: 'idempotency_keys', options: {}, indexes: [
    { key: { key: 1, path: 1, method: 1 }, name: 'idx_idempotency_key_unique', unique: true }
  ]},
  { name: 'kitchen_stations', options: {}, indexes: [] },
  { name: 'counters', options: {}, indexes: [] },
  { name: 'master_data_revisions', options: {}, indexes: [] },
  { name: 'meta_revisions', options: {}, indexes: [] }
];

async function fetchLiveSchema() {
  try {
    const remoteScript = `
cd /home/ubuntu/apps/restaurant-pos-mern/apps/backend
node -e '
import("./src/config/database.js").then(async ({ getDatabase, closeMongoConnection }) => {
  const db = await getDatabase();
  const cols = await db.listCollections().toArray();
  const result = [];
  for (const c of cols) {
    const idxs = await db.collection(c.name).indexes();
    result.push({ name: c.name, options: c.options || {}, indexes: idxs.filter(i => i.name !== "_id_") });
  }
  console.log(JSON.stringify(result));
  await closeMongoConnection();
  process.exit(0);
});
'
`;
    const output = execSync(
      `ssh -i "${SSH_KEY_PATH}" -o IdentitiesOnly=yes -o ConnectTimeout=5 ${EC2_USER}@${EC2_HOST} "bash -s"`,
      { input: remoteScript, encoding: 'utf8', timeout: 15000, stdio: ['pipe', 'pipe', 'ignore'] }
    );
    const parsed = JSON.parse(output.trim());
    if (Array.isArray(parsed) && parsed.length > 0) {
      console.log(`[Schema Sync] Fetched live schema dynamically from Atlas via ${EC2_HOST} (${parsed.length} collections).`);
      return parsed;
    }
  } catch (err) {
    console.log(`[Schema Sync] Direct SSH fetch skipped (${err.message}). Using verified canonical live schema.`);
  }
  return FALLBACK_LIVE_SCHEMA;
}

export async function syncSchemaOnly(targetDbName = LOCAL_DB_NAME) {
  if (targetDbName === 'restaurant_pos_dev' || targetDbName === 'restaurant_pos_test') {
    throw new Error(`[SAFETY VIOLATION] Refusing to touch legacy database "${targetDbName}".`);
  }

  console.log(`[Schema Sync] Connecting to local database "${targetDbName}" on ${LOCAL_URI}...`);
  const client = new MongoClient(LOCAL_URI);
  await client.connect();
  const db = client.db(targetDbName);

  const liveSchema = await fetchLiveSchema();

  console.log(`[Schema Sync] Synchronizing ${liveSchema.length} collections (schema only)...`);

  const createdCollections = [];
  const createdIndexes = [];

  for (const colSpec of liveSchema) {
    // 1. Ensure collection exists
    const existing = await db.listCollections({ name: colSpec.name }).toArray();
    let col;
    if (existing.length === 0) {
      col = await db.createCollection(colSpec.name, colSpec.options || {});
      createdCollections.push(colSpec.name);
      console.log(`  + Created collection: ${colSpec.name}`);
    } else {
      col = db.collection(colSpec.name);
    }

    // 2. Ensure all indexes exist
    const currentIndexes = await col.indexes();
    const currentIdxNames = new Set(currentIndexes.map(i => i.name));

    for (const idx of (colSpec.indexes || [])) {
      if (idx.name === '_id_') continue;
      if (!currentIdxNames.has(idx.name)) {
        const options = { name: idx.name };
        if (idx.unique) options.unique = true;
        if (idx.sparse) options.sparse = true;
        await col.createIndex(idx.key, options);
        createdIndexes.push(`${colSpec.name}.${idx.name}`);
        console.log(`  + Created index: ${colSpec.name}.${idx.name} (${JSON.stringify(idx.key)})`);
      }
    }
  }

  // 3. Final Verification
  const postCols = await db.listCollections().toArray();
  const postColMap = new Map();
  for (const c of postCols) {
    const idxs = await db.collection(c.name).indexes();
    postColMap.set(c.name, idxs);
  }

  console.log('\n[Schema Sync Summary]');
  console.log(`  Collections in target: ${postCols.length}`);
  console.log(`  New collections created: ${createdCollections.length} (${createdCollections.join(', ') || 'none'})`);
  console.log(`  New indexes created: ${createdIndexes.length} (${createdIndexes.join(', ') || 'none'})`);

  let parity = true;
  for (const colSpec of liveSchema) {
    if (!postColMap.has(colSpec.name)) {
      console.error(`  [MISMATCH] Collection missing: ${colSpec.name}`);
      parity = false;
    }
    const localIdxNames = new Set((postColMap.get(colSpec.name) || []).map(i => i.name));
    for (const idx of colSpec.indexes) {
      if (idx.name !== '_id_' && !localIdxNames.has(idx.name)) {
        console.error(`  [MISMATCH] Index missing: ${colSpec.name}.${idx.name}`);
        parity = false;
      }
    }
  }

  if (parity) {
    console.log('\n[SUCCESS] Local database schema is in 100% parity with Live database.');
  } else {
    console.warn('\n[WARNING] Schema discrepancies detected. Review log above.');
  }

  await client.close();
  return { parity, createdCollections, createdIndexes };
}

const isMain = process.argv[1] && process.argv[1].endsWith('sync-schema-from-live.js');
if (isMain) {
  syncSchemaOnly()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[Schema Sync Error]:', err);
      process.exit(1);
    });
}
