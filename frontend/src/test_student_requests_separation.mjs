import assert from "node:assert/strict";
import {
  getActualReturnDate,
  getNormalizedStudentRequestStatus,
  getRequestQuantities,
  isActiveStudentRequest,
} from "./utils/studentRequestStatus.ts";

const makeReq = (overrides = {}) => ({
  id: "req_1",
  request_code: "REQ-001",
  student_id: "stu_1",
  component_id: "comp_1",
  component_name: "Arduino Uno",
  component_sku: "ARD-01",
  quantity: 4,
  purpose: "Project",
  status: "pending",
  requested_at: "2026-12-20T10:00:00Z",
  expected_return_at: "2026-12-30",
  created_at: "2026-12-20T10:00:00Z",
  ...overrides,
});

// 1. Pending request -> active
const pendingReq = makeReq({ status: "pending" });
assert.equal(getNormalizedStudentRequestStatus(pendingReq), "pending");
assert.equal(isActiveStudentRequest(pendingReq), true);

// 2. Approved (borrowed) request -> active
const approvedReq = makeReq({
  status: "approved",
  approved_at: "2026-12-20T11:00:00Z",
  items: [
    {
      id: "ri_1",
      request_id: "req_1",
      component_id: "comp_1",
      requested_qty: 4,
      approved_qty: 4,
      returned_qty: 0,
      status: "approved",
    },
  ],
});
assert.equal(getNormalizedStudentRequestStatus(approvedReq), "approved");
assert.equal(isActiveStudentRequest(approvedReq), true);
assert.deepEqual(getRequestQuantities(approvedReq), {
  requested: 4,
  approved: 4,
  returned: 0,
  remaining: 4,
});

// 3. Partially returned -> active with remaining qty
const partialReq = makeReq({
  status: "partially-returned",
  items: [
    {
      id: "ri_1",
      request_id: "req_1",
      component_id: "comp_1",
      requested_qty: 4,
      approved_qty: 4,
      returned_qty: 1,
      status: "partially-returned",
    },
  ],
});
assert.equal(getNormalizedStudentRequestStatus(partialReq), "partially-returned");
assert.equal(isActiveStudentRequest(partialReq), true);
assert.deepEqual(getRequestQuantities(partialReq), {
  requested: 4,
  approved: 4,
  returned: 1,
  remaining: 3,
});

// 4. Return pending -> active
const returnPendingReq = makeReq({
  status: "approved",
  return_history: [
    {
      id: "ret_1",
      return_code: "RET-001",
      original_request_id: "req_1",
      status: "pending",
      submitted_at: "2026-12-21T09:00:00Z",
      items: [],
    },
  ],
  items: [
    {
      id: "ri_1",
      request_id: "req_1",
      component_id: "comp_1",
      requested_qty: 4,
      approved_qty: 4,
      returned_qty: 0,
      status: "approved",
    },
  ],
});
assert.equal(getNormalizedStudentRequestStatus(returnPendingReq), "return-pending");
assert.equal(isActiveStudentRequest(returnPendingReq), true);

// 5. Fully returned (status='returned' or returned_qty === approved_qty with approved return) -> completed
const returnedReq = makeReq({
  status: "returned",
  returned_at: "2026-12-22T12:00:00Z",
  items: [
    {
      id: "ri_1",
      request_id: "req_1",
      component_id: "comp_1",
      requested_qty: 4,
      approved_qty: 4,
      returned_qty: 4,
      status: "returned",
    },
  ],
});
assert.equal(getNormalizedStudentRequestStatus(returnedReq), "returned");
assert.equal(isActiveStudentRequest(returnedReq), false);
assert.equal(getActualReturnDate(returnedReq), "2026-12-22T12:00:00Z");

const inferredReturnedReq = makeReq({
  status: "return-approved",
  return_history: [
    {
      id: "ret_2",
      return_code: "RET-002",
      original_request_id: "req_1",
      status: "approved",
      submitted_at: "2026-12-22T11:00:00Z",
      reviewed_at: "2026-12-22T12:30:00Z",
      items: [],
    },
  ],
  items: [
    {
      id: "ri_1",
      request_id: "req_1",
      component_id: "comp_1",
      requested_qty: 4,
      approved_qty: 4,
      returned_qty: 4,
      status: "returned",
    },
  ],
});
assert.equal(getNormalizedStudentRequestStatus(inferredReturnedReq), "returned");
assert.equal(isActiveStudentRequest(inferredReturnedReq), false);
assert.equal(getActualReturnDate(inferredReturnedReq), "2026-12-22T12:30:00Z");

// 6. Rejected -> completed (removed from My Requests, kept in History)
const rejectedReq = makeReq({
  status: "rejected",
  rejection_reason: "Out of stock for lab",
});
assert.equal(getNormalizedStudentRequestStatus(rejectedReq), "rejected");
assert.equal(isActiveStudentRequest(rejectedReq), false);

// 7. Cancelled -> completed (removed from My Requests, kept in History)
const cancelledReq = makeReq({ status: "cancelled" });
assert.equal(getNormalizedStudentRequestStatus(cancelledReq), "cancelled");
assert.equal(isActiveStudentRequest(cancelledReq), false);

console.log("ALL STUDENT REQUESTS & HISTORY SEPARATION TESTS PASSED (7/7)");
