import { checkSchema, type LogRecord, LogRecordSchema } from "@mimichunterz/mobileuse-protocol";
import { expect } from "vitest";
import type { MobileUse } from "./cli.ts";

export function parseLog(line: string): LogRecord {
  const row: unknown = JSON.parse(line);
  if (!checkSchema(LogRecordSchema, row)) throw new Error(`Invalid log: ${line}`);
  return row;
}

export function history(cli: MobileUse, ...filters: string[]) {
  const { code, stdout, stderr } = cli.raw("logs", ...filters);
  expect(code, stderr).toBe(0);
  expect(stderr).toBe("");
  if (!stdout) return [];
  expect(stdout.endsWith("\n")).toBe(true);
  return stdout.trimEnd().split("\n").map(parseLog);
}

export function checkHistory(cli: MobileUse, app: string, pid: number) {
  const token = `Console-${pid}`;
  const filters = [
    "--app",
    app,
    "--tag",
    "Auth",
    "--tag",
    "Login",
    "--pid",
    String(pid),
    "--text",
    token,
  ];
  const rows = history(cli, ...filters, "--since", "2m", "--level", "error");
  expect(rows).toMatchObject([
    { pid, app, tag: "Auth", level: "error", message: `${token} error\nsecond line` },
  ]);
  const row = rows[0];
  expect(row?.timestamp).toMatch(/Z$/);
  expect(
    history(cli, ...filters, "--tid", String(row?.tid), "--level", "info").length,
  ).toBeGreaterThan(1);
  expect(history(cli, ...filters, "--since", "1ms")).toEqual([]);
  const script = `const list=[];await mobileuse.logs({app:${JSON.stringify(app)},tag:["Login","Auth"],pid:${pid},text:"${token}",since:"2m",level:"error",onRecord(row){list.push(row);return false}});return list`;
  expect(cli("run", script)).toEqual(rows);
  return row;
}
