import { test } from "vitest";
import { verifyInput } from "./tap.ts";

test(
  "rejects input after shutdown and restores taps and longpress after reboot",
  () => verifyInput("reconnect"),
  600000,
);
