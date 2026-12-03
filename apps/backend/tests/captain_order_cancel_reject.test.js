import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import supertest from 'supertest';
import { app } from '../src/app.js';
import { setupTestDatabase, teardownTestDatabase } from './helpers/testDb.js';

describe('Captain Order Cancel / Reject & Immediate Table Release', () => {
  let request;
  let captainToken;
  let testBranchId;
  let testTable;
  let testProduct;

  before(async () => {
    await setupTestDatabase({ seed: true });
    request = supertest(app);

    const loginRes = await request
      .post('/api/v1/auth/login')
      .send({ username: 'captain', password: 'captain123' })
      .expect(200);

    captainToken = loginRes.body.data.tokens.access || loginRes.body.data.tokens.accessToken;
    testBranchId = (loginRes.body.data.user.branchIds && loginRes.body.data.user.branchIds[0]) || 'branch-main';

    const tblRes = await request
      .get(`/api/v1/tables?branchId=${testBranchId}`)
      .set('Authorization', `Bearer ${captainToken}`)
      .expect(200);

    const tables = tblRes.body.data;
    assert(tables.length >= 1, 'Must have at least 1 table for tests');
    testTable = tables[0];

    const prodRes = await request
      .get(`/api/v1/menu/products?branchId=${testBranchId}`)
      .set('Authorization', `Bearer ${captainToken}`)
      .expect(200);
    const products = prodRes.body.data.items || prodRes.body.data;
    assert(products.length >= 1, 'Must have at least 1 product for tests');
    testProduct = products[0];
  });

  after(async () => {
    await teardownTestDatabase();
  });

  it('allows Captain to cancel an order placed by mistake and immediately releases the table', async () => {
    const createRes = await request
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${captainToken}`)
      .send({
        branchId: testBranchId,
        tableId: testTable._id || testTable.id,
        items: [{ productId: testProduct._id || testProduct.id, quantity: 1 }],
        submitImmediately: true,
      })
      .expect(201);

    const orderId = createRes.body.data._id || createRes.body.data.id;
    assert(orderId);

    // Table should be occupied before cancellation
    const occupiedTablesRes = await request
      .get(`/api/v1/tables?branchId=${testBranchId}`)
      .set('Authorization', `Bearer ${captainToken}`)
      .expect(200);
    const occupiedTable = occupiedTablesRes.body.data.find(
      (t) => String(t._id || t.id) === String(testTable._id || testTable.id)
    );
    assert.notEqual(occupiedTable.status, 'AVAILABLE');

    // Captain cancels without reason -> 400
    await request
      .post(`/api/v1/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${captainToken}`)
      .send({ reason: '   ' })
      .expect(400);

    // Captain cancels with reason -> 200
    const cancelRes = await request
      .post(`/api/v1/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${captainToken}`)
      .send({ reason: 'Placed by mistake' })
      .expect(200);

    assert.equal(cancelRes.body.data.status, 'CANCELLED');

    // Table should be AVAILABLE immediately
    const tablesAfterRes = await request
      .get(`/api/v1/tables?branchId=${testBranchId}`)
      .set('Authorization', `Bearer ${captainToken}`)
      .expect(200);
    const releasedTable = tablesAfterRes.body.data.find(
      (t) => String(t._id || t.id) === String(testTable._id || testTable.id)
    );
    assert.equal(releasedTable.status, 'AVAILABLE');
    assert.equal(releasedTable.activeOrderId, null);
  });

  it('allows Captain to reject an order placed by mistake and immediately releases the table', async () => {
    const createRes = await request
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${captainToken}`)
      .send({
        branchId: testBranchId,
        tableId: testTable._id || testTable.id,
        items: [{ productId: testProduct._id || testProduct.id, quantity: 2 }],
        submitImmediately: true,
      })
      .expect(201);

    const orderId = createRes.body.data._id || createRes.body.data.id;
    assert(orderId);

    // Captain rejects with reason -> 200
    const rejectRes = await request
      .post(`/api/v1/orders/${orderId}/reject`)
      .set('Authorization', `Bearer ${captainToken}`)
      .send({ reason: 'Wrong table selected' })
      .expect(200);

    assert.equal(rejectRes.body.data.status, 'REJECTED');

    // Table should be AVAILABLE immediately and ready for a new order
    const tablesAfterRes = await request
      .get(`/api/v1/tables?branchId=${testBranchId}`)
      .set('Authorization', `Bearer ${captainToken}`)
      .expect(200);
    const releasedTable = tablesAfterRes.body.data.find(
      (t) => String(t._id || t.id) === String(testTable._id || testTable.id)
    );
    assert.equal(releasedTable.status, 'AVAILABLE');
    assert.equal(releasedTable.activeOrderId, null);
  });

  it('merges quantity instead of duplicating line items when adding/updating an existing item on an order and bill', async () => {
    const createRes = await request
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${captainToken}`)
      .send({
        branchId: testBranchId,
        tableId: testTable._id || testTable.id,
        items: [{ productId: testProduct._id || testProduct.id, quantity: 1 }],
        submitImmediately: true,
      })
      .expect(201);

    const orderId = createRes.body.data._id || createRes.body.data.id;
    const itemId = createRes.body.data.items[0]._id || createRes.body.data.items[0].id;

    // Add 2 more of the same product
    const modRes = await request
      .post(`/api/v1/orders/${orderId}/items`)
      .set('Authorization', `Bearer ${captainToken}`)
      .send({
        items: [{ productId: testProduct._id || testProduct.id, quantity: 2 }],
        reason: 'Guest ordered 2 more',
      })
      .expect(200);

    const activeItemsAfterAdd = modRes.body.data.order.items.filter(
      (it) => (it.status || 'ACTIVE') !== 'CANCELLED'
    );
    assert.equal(activeItemsAfterAdd.length, 1);
    assert.equal(activeItemsAfterAdd[0].quantity, 3);

    // Decrease quantity to 2
    const decRes = await request
      .post(`/api/v1/orders/${orderId}/update-item-qty`)
      .set('Authorization', `Bearer ${captainToken}`)
      .send({
        itemId,
        quantity: 2,
        reason: 'Reduced by 1',
      })
      .expect(200);

    const decOrder = decRes.body.data.order || decRes.body.data;
    const activeItemsAfterDec = decOrder.items.filter(
      (it) => (it.status || 'ACTIVE') !== 'CANCELLED'
    );
    assert.equal(activeItemsAfterDec.length, 1);
    assert.equal(activeItemsAfterDec[0].quantity, 2);

    // Generate bill and verify only 1 line item with quantity 2
    const billRes = await request
      .post(`/api/v1/orders/${orderId}/bill`)
      .set('Authorization', `Bearer ${captainToken}`)
      .send({})
      .expect(201);

    assert.equal(billRes.body.data.items.length, 1);
    assert.equal(billRes.body.data.items[0].quantity, 2);

    // Clean up by cancelling order so table is released
    await request
      .post(`/api/v1/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${captainToken}`)
      .send({ reason: 'Test cleanup' })
      .expect(200);
  });
});
