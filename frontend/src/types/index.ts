export type UserRole = "student" | "faculty" | "admin";

export type RequestStatus =
  | "pending"
  | "approved"
  | "partially-returned"
  | "return-pending"
  | "rejected"
  | "returned"
  | "cancelled"
  | "overdue"
  | "return-requested"
  | "return_requested"
  | "return-approved"
  | "return-rejected";

export interface RequestItem {
  id: string;
  request_id: string;
  component_id: string;
  component_sku?: string | null;
  component_name?: string;
  component_category?: string;
  component_image?: string | null;
  available_stock?: number;
  requested_qty: number;
  approved_qty: number;
  returned_qty: number;
  pending_return_qty?: number;
  outstanding_qty?: number;
  status: string;
  remarks?: string;
  reviewed_by?: string;
  reviewed_at?: string;
}

export interface ReturnRequestItem {
  id: string;
  return_request_id: string;
  request_item_id: string;
  component_id: string;
  component_sku?: string | null;
  component_name?: string;
  component_category?: string;
  component_image?: string | null;
  return_qty: number;
  approved_qty?: number;
  issued_qty?: number;
  previously_returned_qty?: number;
  outstanding_qty?: number;
}

export interface ReturnRequestRecord {
  id: string;
  return_code: string;
  original_request_id: string;
  original_request_code: string;
  student_id: string;
  status: string;
  condition?: string;
  student_remarks?: string;
  faculty_remarks?: string;
  reviewed_by?: string;
  reviewed_by_name?: string | null;
  reviewed_by_role?: string | null;
  reviewed_by_faculty_id?: string | null;
  reviewed_by_email?: string | null;
  reviewed_at?: string;
  submitted_at: string;
  items?: ReturnRequestItem[];
}

export type ComponentCategory = string;

export type LogSeverity = "info" | "warning" | "critical";

export interface Profile {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  register_number?: string;
  roll_number?: string;
  faculty_id?: string;
  department: string;
  year_of_study?: string;
  batch_id?: string | null;
  batch_name?: string | null;
  institution?: string;
  phone?: string;
  avatar_url?: string;
  is_active: boolean;
  suspended_reason?: string | null;
  suspended_at?: string | null;
  firebase_uid?: string;
  created_at: string;
  updated_at: string;
  username?: string;
}

export interface ComponentItem {
  id: string;
  sku: string;
  name: string;
  category: ComponentCategory;
  description: string;
  total_stock: number;
  available_stock: number;
  borrowed_stock: number;
  min_threshold?: number;
  min_stock_threshold?: number;
  min_stock?: number;
  cabinet: string;
  shelf: string;
  location_details?: string;
  image_url: string;
  datasheet_url?: string;
  unit_cost: number;
  unit?: string;
  location?: string;
  is_active?: boolean;
  manufacturer?: string;
  model_number?: string;
  part_number?: string;
  technical_specs?: string;
  max_stock?: number;
  reorder_level?: number;
  stock_condition?: string;
  supplier_name?: string;
  supplier_contact?: string;
  purchase_date?: string;
  po_number?: string;
  invoice_number?: string;
  warranty_period?: string;
  building?: string;
  department?: string;
  room_number?: string;
  storage_position?: string;
  qr_code?: string;
  barcode?: string;
  created_by?: string;
  updated_by?: string;
  low_stock_alert?: boolean;
  created_at: string;
  updated_at: string;
}

export interface BorrowRequest {
  id: string;
  request_code: string;
  verification_token?: string;
  student_id: string;
  student_name?: string;
  student_register_no?: string;
  student_email?: string;
  student_phone?: string | null;
  student_department?: string;
  student_year?: string;
  student_batch_id?: string | null;
  student_batch_name?: string | null;
  component_id: string;
  component_name?: string;
  component_category?: ComponentCategory;
  component_sku?: string;
  component_image?: string;
  quantity: number;
  purpose: string;
  notes?: string;
  status: RequestStatus;
  approved_by?: string;
  approved_by_id?: string;
  approved_by_name?: string;
  approved_by_email?: string;
  approver_name?: string;
  approval_status?: string;
  approval_remarks?: string;
  rejection_reason?: string;
  requested_at: string;
  approved_at?: string;
  expected_return_at: string;
  return_requested_at?: string;
  returned_at?: string;
  return_reviewed_by?: string;
  return_reviewed_by_name?: string;
  return_reviewed_by_role?: string | null;
  return_reviewed_by_faculty_id?: string | null;
  return_reviewed_by_email?: string | null;
  return_status?: string;
  return_condition?: string;
  return_description?: string;
  return_missing_details?: string;
  return_damaged_details?: string;
  return_remarks?: string;
  created_at: string;
  items?: RequestItem[];
  return_history?: ReturnRequestRecord[];
  total_items?: number;
  is_multi_item?: boolean;
  total_requested_qty?: number;
  total_approved_qty?: number;
  total_returned_qty?: number;
  total_outstanding_qty?: number;
  total_pending_return_qty?: number;
  is_partial_return_record?: boolean;
  return_code?: string;
  original_request_id?: string;
  original_request_code?: string;
  return_record_id?: string;
  return_record_status?: string;
  return_items?: ReturnRequestItem[];
}

export interface PurchaseOrderLineItem {
  id: string;
  purchase_order_id?: string;
  po_number?: string;
  line_index?: number;
  component_id?: string | null;
  component_name: string;
  description?: string;
  component_category: string;
  hsn_code?: string;
  quantity: number;
  unit?: string;
  unit_cost: number;
  discount?: number;
  discount_amount?: number;
  tax_rate?: number;
  gst_amount?: number;
  additional_charges?: number;
  total_cost: number;
  location?: string;
  cabinet?: string;
  shelf?: string;
}

export interface PurchaseOrder {
  id: string;
  po_number: string; // e.g. PO-2026-0891
  supplier_name: string; // e.g. Element14, Mouser, Robocraze
  supplier_contact?: string;
  supplier_address?: string;
  supplier_gst?: string;
  invoice_number?: string;
  invoice_date?: string;
  due_date?: string;
  storage_location?: string;
  subtotal?: number | null;
  discount?: number | null;
  cgst?: number | null;
  sgst?: number | null;
  igst?: number | null;
  cess?: number | null;
  freight_charges?: number | null;
  packing_charges?: number | null;
  other_charges?: number | null;
  round_off?: number | null;
  component_id: string;
  component_name: string;
  component_category: ComponentCategory;
  quantity: number;
  unit_cost: number;
  total_cost: number;
  purchased_by: string;
  purchased_by_name: string;
  invoice_ref?: string;
  cabinet: string;
  shelf: string;
  status: "delivered" | "processing" | "cancelled";
  purchased_at: string;
  created_at: string;
  line_items?: PurchaseOrderLineItem[];
  legacy_line_items_unavailable?: boolean;
}



export interface NotificationItem {
  id: string;
  user_id: string;
  title: string;
  message: string;
  type: "info" | "success" | "warning" | "danger" | "error";
  is_read: boolean;
  link?: string;
  link_url?: string;
  event_type?: string;
  request_id?: string;
  return_id?: string;
  component_name?: string;
  created_at: string;
}

export interface SystemOverviewStats {
  totalUsers: number;
  totalStudents: number;
  totalFaculty: number;
  totalAdmins: number;
  totalComponents: number;
  availableStock: number;
  borrowedStock: number;
  outstandingStock: number;
  lowStockItemsCount: number;
  outOfStockItemsCount: number;
  pendingRequestsCount: number;
  pendingReturnsCount: number;
  activeLoansCount: number;
  totalPurchasesCount: number;
}
