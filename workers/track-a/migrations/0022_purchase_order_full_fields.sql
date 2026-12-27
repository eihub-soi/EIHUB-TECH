-- Migration 0022: Persist complete invoice metadata, financial breakdown,
-- and item-level details on purchase_orders and purchase_order_items.

ALTER TABLE purchase_orders ADD COLUMN supplier_contact TEXT DEFAULT '';
ALTER TABLE purchase_orders ADD COLUMN supplier_address TEXT DEFAULT '';
ALTER TABLE purchase_orders ADD COLUMN supplier_gst TEXT DEFAULT '';
ALTER TABLE purchase_orders ADD COLUMN invoice_number TEXT DEFAULT '';
ALTER TABLE purchase_orders ADD COLUMN invoice_date TEXT DEFAULT '';
ALTER TABLE purchase_orders ADD COLUMN due_date TEXT DEFAULT '';
ALTER TABLE purchase_orders ADD COLUMN storage_location TEXT DEFAULT '';
ALTER TABLE purchase_orders ADD COLUMN subtotal REAL;
ALTER TABLE purchase_orders ADD COLUMN discount REAL;
ALTER TABLE purchase_orders ADD COLUMN cgst REAL;
ALTER TABLE purchase_orders ADD COLUMN sgst REAL;
ALTER TABLE purchase_orders ADD COLUMN igst REAL;
ALTER TABLE purchase_orders ADD COLUMN cess REAL;
ALTER TABLE purchase_orders ADD COLUMN freight_charges REAL;
ALTER TABLE purchase_orders ADD COLUMN packing_charges REAL;
ALTER TABLE purchase_orders ADD COLUMN other_charges REAL;
ALTER TABLE purchase_orders ADD COLUMN round_off REAL;

ALTER TABLE purchase_order_items ADD COLUMN description TEXT DEFAULT '';
ALTER TABLE purchase_order_items ADD COLUMN discount_amount REAL DEFAULT 0;
ALTER TABLE purchase_order_items ADD COLUMN additional_charges REAL DEFAULT 0;
ALTER TABLE purchase_order_items ADD COLUMN cabinet TEXT DEFAULT '';
ALTER TABLE purchase_order_items ADD COLUMN shelf TEXT DEFAULT '';
