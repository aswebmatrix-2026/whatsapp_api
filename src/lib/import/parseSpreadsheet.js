import Papa from "papaparse";
import ExcelJS from "exceljs";
import { AppError } from "../errors.js";

export const IMPORT_LIMITS = {
  maxBytes: 5 * 1024 * 1024,
  maxRows: Number(process.env.IMPORT_MAX_ROWS) || 5000,
  maxColumns: 30,
  maxCellLength: 300,
  maxZipUncompressedBytes: 60 * 1024 * 1024,
  maxZipEntries: 500,
};

const bad = (message, status = 400) => new AppError(message, { status, code: "INVALID_IMPORT_FILE" });

/** Reads the ZIP central directory to add up uncompressed sizes WITHOUT inflating anything (zip-bomb guard). */
export function zipUncompressedSize(buffer) {
  const scanFrom = Math.max(0, buffer.length - 65_557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= scanFrom; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw bad("The file is not a valid .xlsx workbook");
  const entries = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  if (entries > IMPORT_LIMITS.maxZipEntries) throw bad("The workbook contains too many parts to be a normal spreadsheet");
  let total = 0;
  for (let i = 0; i < entries; i++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) throw bad("The file is not a valid .xlsx workbook");
    const size = buffer.readUInt32LE(offset + 24);
    if (size === 0xffffffff) throw bad("The workbook is too large to import");
    total += size;
    offset += 46 + buffer.readUInt16LE(offset + 28) + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
  return total;
}

/** Decides the type from the file name AND the file contents, so a renamed file cannot sneak through. */
export function detectImportType(fileName, buffer) {
  const lower = String(fileName || "").toLowerCase();
  if (!buffer?.length) throw bad("The file is empty");
  if (buffer.length > IMPORT_LIMITS.maxBytes) throw bad(`File is too large (max ${IMPORT_LIMITS.maxBytes / 1024 / 1024} MB)`, 413);

  if (lower.endsWith(".xlsx")) {
    if (buffer.readUInt32BE(0) !== 0x504b0304) throw bad("This is not a real .xlsx file (it may be an old .xls or a renamed file). Save it as .xlsx or .csv");
    return "xlsx";
  }
  if (lower.endsWith(".csv")) {
    if (buffer.subarray(0, 4096).includes(0)) throw bad("This looks like a binary file, not a CSV");
    return "csv";
  }
  throw bad("Only .csv and .xlsx files can be imported");
}

const clip = (value) => String(value ?? "").replace(/\u0000/g, "").trim().slice(0, IMPORT_LIMITS.maxCellLength);

function excelCellToString(value) {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "number") return Number.isInteger(value) && Math.abs(value) < 1e21 ? BigInt(value).toString() : String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "object") {
    if (Array.isArray(value.richText)) return value.richText.map((part) => part.text).join("");
    if ("result" in value) return excelCellToString(value.result);
    if ("text" in value) return excelCellToString(value.text);
    if ("error" in value) return "";
  }
  return String(value);
}

function shape(matrix) {
  if (matrix.length < 2) throw bad("The file needs a header row and at least one data row");
  const width = Math.max(...matrix.map((row) => row.cells.length));
  const headerRow = matrix[0].cells;
  let lastHeader = headerRow.length;
  while (lastHeader > 0 && !headerRow[lastHeader - 1]) lastHeader -= 1;
  const columns = Math.max(lastHeader, 1);
  if (Math.max(columns, Math.min(width, columns)) > IMPORT_LIMITS.maxColumns) throw bad(`Too many columns (max ${IMPORT_LIMITS.maxColumns})`);

  const seen = new Map();
  const headers = Array.from({ length: columns }, (_, i) => {
    let name = headerRow[i] || `Column ${i + 1}`;
    const count = (seen.get(name) || 0) + 1;
    seen.set(name, count);
    return count > 1 ? `${name} (${count})` : name;
  });

  const rows = matrix.slice(1).map((row) => ({ index: row.index, cells: Array.from({ length: columns }, (_, i) => row.cells[i] ?? "") }));
  if (rows.length > IMPORT_LIMITS.maxRows) throw bad(`The file has ${rows.length} rows. The limit is ${IMPORT_LIMITS.maxRows} per import. Split the file and import in parts`, 413);
  return { headers, rows };
}

export function parseCsv(buffer) {
  let text = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
  if (text.includes("\uFFFD")) text = new TextDecoder("windows-1252").decode(buffer); // files saved by older Excel versions
  text = text.replace(/^\uFEFF/, "");
  const parsed = Papa.parse(text, { skipEmptyLines: "greedy" });
  if (parsed.errors.some((e) => e.type === "Quotes")) throw bad("The CSV has an unclosed quote. Open it in a spreadsheet app and save it again");
  const matrix = parsed.data.map((cells, i) => ({ index: i + 1, cells: cells.map(clip) }));
  return shape(matrix);
}

export async function parseXlsx(buffer) {
  if (zipUncompressedSize(buffer) > IMPORT_LIMITS.maxZipUncompressedBytes) throw bad("The workbook expands to an unreasonable size and was rejected");
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch {
    throw bad("The workbook could not be read. Open it in Excel, save it again as .xlsx and retry");
  }
  const sheet = workbook.worksheets.find((s) => s.state !== "hidden") || workbook.worksheets[0];
  if (!sheet) throw bad("The workbook has no sheets");
  const matrix = [];
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (matrix.length > IMPORT_LIMITS.maxRows + 1) return;
    const cells = [];
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      if (col <= IMPORT_LIMITS.maxColumns + 5) cells[col - 1] = clip(excelCellToString(cell.value));
    });
    if (cells.some((c) => c)) matrix.push({ index: rowNumber, cells: Array.from(cells, (c) => c ?? "") });
  });
  return shape(matrix);
}

export async function parseSpreadsheet(buffer, type) {
  return type === "xlsx" ? parseXlsx(buffer) : parseCsv(buffer);
}
