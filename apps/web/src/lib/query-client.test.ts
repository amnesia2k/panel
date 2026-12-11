import { describe, expect, it } from "vitest";
import { ApiContractError, ApiRequestError } from "./api/request";
import { shouldRetry } from "./query-client";

describe("shouldRetry", () => {
  it.each([0, 408, 429, 500, 503])("retries once after a %i", (status) => {
    expect(shouldRetry(0, new ApiRequestError(status, "x"))).toBe(true);
    expect(shouldRetry(1, new ApiRequestError(status, "x"))).toBe(false);
  });

  it.each([400, 401, 403, 404, 409])("never retries a %i: it would fail the same way", (status) => {
    expect(shouldRetry(0, new ApiRequestError(status, "x"))).toBe(false);
  });

  it("never retries when the response broke the contract", () => {
    expect(shouldRetry(0, new ApiContractError("x"))).toBe(false);
  });
});
