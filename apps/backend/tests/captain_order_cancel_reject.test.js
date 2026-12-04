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
  });

  it('allows privileged billing/admin staff to modify items on a COMPLETED order and settled bill', async () => {
    const adminLoginRes = await request
      .post('/api/v1/auth/login')
      .send({ username: 'owner', password: 'owner123' })
      .expect(200);
    const ownerToken =
      adminLoginRes.body.data.tokens.access || adminLoginRes.body.data.tokens.accessToken;

    const tblRes = await request
      .get(`/api/v1/tables?branchId=${testBranchId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    const secondTable = tblRes.body.data[1] || testTable;

    // 1. Create order and generate bill
    const createRes = await request
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        branchId: testBranchId,
        tableId: secondTable._id || secondTable.id,
        items: [{ productId: testProduct._id || testProduct.id, quantity: 1 }],
        submitImmediately: true,
      })
      .expect(201);

    const orderId = createRes.body.data._id || createRes.body.data.id;

    const billRes = await request
      .post(`/api/v1/orders/${orderId}/bill`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({})
      .expect(201);
    const billId = billRes.body.data._id || billRes.body.data.id;
    const grandTotal = billRes.body.data.grandTotal;

    // 2. Settle bill -> order & bill become COMPLETED
    await request
      .post(`/api/v1/bills/${billId}/payments`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        mode: 'CASH',
        amount: grandTotal,
      })
      .expect(201);

    await request
      .post(`/api/v1/bills/${billId}/close`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({})
      .expect(200);

    // Table must be AVAILABLE immediately after bill settlement
    const tablesAfterCloseRes = await request
      .get(`/api/v1/tables?branchId=${testBranchId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    const releasedSecondTable = tablesAfterCloseRes.body.data.find(
      (t) => String(t._id || t.id) === String(secondTable._id || secondTable.id)
    );
    assert.equal(releasedSecondTable.status, 'AVAILABLE');
    assert.equal(releasedSecondTable.activeOrderId, null);

    // 3. Modify COMPLETED order by adding 1 more of the same item
    const modRes = await request
      .post(`/api/v1/orders/${orderId}/items`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        items: [{ productId: testProduct._id || testProduct.id, quantity: 1 }],
        reason: 'Post-settlement adjustment',
      })
      .expect(200);

    const activeItems = modRes.body.data.order.items.filter(
      (it) => (it.status || 'ACTIVE') !== 'CANCELLED'
    );
    assert.equal(activeItems.length, 1);
    assert.equal(activeItems[0].quantity, 2);

    // 4. Decrease quantity on COMPLETED order
    const itemId = activeItems[0]._id || activeItems[0].id;
    const qtyRes = await request
      .post(`/api/v1/orders/${orderId}/update-item-qty`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        itemId,
        quantity: 1,
        reason: 'Reverted quantity',
      })
      .expect(200);

    const updatedOrder = qtyRes.body.data.order || qtyRes.body.data;
    assert.equal(updatedOrder.items.filter((i) => (i.status || 'ACTIVE') !== 'CANCELLED')[0].quantity, 1);
  });

  it('allows Captain to remove an item from an order and releases table immediately when Captain prints/generates bill', async () => {
    const prodRes = await request
      .get(`/api/v1/menu/products?branchId=${testBranchId}`)
      .set('Authorization', `Bearer ${captainToken}`)
      .expect(200);
    const products = prodRes.body.data.items || prodRes.body.data;
    const secondProduct = products[1] || testProduct;

    const createRes = await request
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${captainToken}`)
      .send({
        branchId: testBranchId,
        tableId: testTable._id || testTable.id,
        items: [
          { productId: testProduct._id || testProduct.id, quantity: 1 },
          { productId: secondProduct._id || secondProduct.id, quantity: 1 },
        ],
        submitImmediately: true,
      })
      .expect(201);

    const orderId = createRes.body.data._id || createRes.body.data.id;
    const secondItemId = createRes.body.data.items[1]._id || createRes.body.data.items[1].id;

    // Captain removes an item from the ordered list
    const removeRes = await request
      .post(`/api/v1/orders/${orderId}/cancel-item`)
      .set('Authorization', `Bearer ${captainToken}`)
      .send({ itemId: secondItemId, reason: 'Customer removed item' })
      .expect(200);

    const activeAfterRemove = removeRes.body.data.order.items.filter(
      (i) => (i.status || 'ACTIVE') !== 'CANCELLED'
    );
    assert.equal(activeAfterRemove.length, 1);

    // Captain prints/generates bill -> table must immediately become AVAILABLE
    await request
      .post(`/api/v1/orders/${orderId}/bill`)
      .set('Authorization', `Bearer ${captainToken}`)
      .send({ completeOrder: true })
      .expect(201);

    const tablesRes = await request
      .get(`/api/v1/tables?branchId=${testBranchId}`)
      .set('Authorization', `Bearer ${captainToken}`)
      .expect(200);
    const tbl = tablesRes.body.data.find(
      (t) => String(t._id || t.id) === String(testTable._id || testTable.id)
    );
    assert.equal(tbl.status, 'AVAILABLE');
    assert.equal(tbl.activeOrderId, null);
  });
});
