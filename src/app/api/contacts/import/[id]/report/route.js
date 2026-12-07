import { NextResponse } from "next/server";
import { adminRoute } from "@/lib/auth/guard";
import { buildErrorReport } from "@/services/importService";

/** CSV of every row that was rejected or skipped, with the reason. Formula-safe for Excel. */
export const GET = adminRoute(async (_request, { admin, params }) => {
  const report = await buildErrorReport((await params).id, admin._id);
  return new NextResponse(report.csv, { status: 200, headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${report.fileName}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Row-Count": String(report.count) } });
});
