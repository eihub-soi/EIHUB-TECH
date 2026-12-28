export type ImportSystemField =
  | "name"
  | "category"
  | "total_stock"
  | "description"
  | "location"
  | "unit"
  | "minimum_stock"
  | "sku"
  | "unit_cost"
  | "image_url";

export interface ImportFieldMeta {
  field: ImportSystemField;
  label: string;
  required: boolean;
}

export const IMPORT_FIELD_DEFINITIONS: ImportFieldMeta[] = [
  { field: "name", label: "Component Name", required: true },
  { field: "category", label: "Category", required: false },
  { field: "total_stock", label: "Quantity / Stock", required: false },
  { field: "description", label: "Description", required: false },
  { field: "location", label: "Storage Location", required: false },
  { field: "unit", label: "Measurement Unit", required: false },
  { field: "minimum_stock", label: "Minimum Stock", required: false },
  { field: "sku", label: "SKU / Code", required: false },
  { field: "unit_cost", label: "Unit Cost", required: false },
  { field: "image_url", label: "Image URL", required: false },
];

export function normalizeImportHeader(rawHeader: string): string {
  return String(rawHeader || "")
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
}

export const HEADER_ALIAS_MAP: Record<string, ImportSystemField> = {
  // name
  name: "name",
  "component name": "name",
  "item name": "name",
  "product name": "name",
  component: "name",
  title: "name",
  particulars: "name",
  material: "name",
  "item description": "name",
  // category
  category: "category",
  "component category": "category",
  type: "category",
  group: "category",
  // quantity / stock
  quantity: "total_stock",
  qty: "total_stock",
  stock: "total_stock",
  "total stock": "total_stock",
  "available quantity": "total_stock",
  count: "total_stock",
  nos: "total_stock",
  // description
  description: "description",
  details: "description",
  specifications: "description",
  specification: "description",
  desc: "description",
  notes: "description",
  // location
  location: "location",
  "storage location": "location",
  lab: "location",
  cabinet: "location",
  shelf: "location",
  rack: "location",
  // unit
  unit: "unit",
  "measurement unit": "unit",
  "unit type": "unit",
  uom: "unit",
  // minimum_stock
  "minimum stock": "minimum_stock",
  "min stock": "minimum_stock",
  "reorder level": "minimum_stock",
  // sku / code
  sku: "sku",
  "component id": "sku",
  id: "sku",
  "item code": "sku",
  code: "sku",
  // unit_cost
  "unit price": "unit_cost",
  price: "unit_cost",
  rate: "unit_cost",
  cost: "unit_cost",
  "unit cost": "unit_cost",
  // image_url
  "image url": "image_url",
  imageurl: "image_url",
  "photo url": "image_url",
  photourl: "image_url",
  image: "image_url",
  photo: "image_url",
};

export interface ColumnMappingResult {
  /** Maps column index -> ImportSystemField (or "" if ignored) */
  columnToField: Record<number, ImportSystemField | "">;
  /** Whether the required 'name' field was matched unambiguously */
  hasRequiredName: boolean;
  /** Whether automatic recognition is uncertain (missing name or duplicate field collisions) */
  needsManualMapping: boolean;
}

export function autoMapHeaders(headers: string[]): ColumnMappingResult {
  const columnToField: Record<number, ImportSystemField | ""> = {};
  const assignedFields = new Set<ImportSystemField>();
  let hasCollision = false;

  headers.forEach((raw, idx) => {
    const normalized = normalizeImportHeader(raw);
    const matched = HEADER_ALIAS_MAP[normalized] ?? "";
    if (matched) {
      if (assignedFields.has(matched)) {
        // Keep first match automatically, mark uncertain so user can review if needed
        columnToField[idx] = "";
        hasCollision = true;
      } else {
        columnToField[idx] = matched;
        assignedFields.add(matched);
      }
    } else {
      columnToField[idx] = "";
    }
  });

  const hasRequiredName = assignedFields.has("name");
  return {
    columnToField,
    hasRequiredName,
    needsManualMapping: !hasRequiredName || hasCollision,
  };
}
