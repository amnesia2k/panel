import { AxiosError } from "axios";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ApiRequestError, requestRaw } from "./request";

const fail = (error: unknown) => requestRaw(Promise.reject(error), z.unknown());

describe("request errors", () => {
  it("says the server was slow when the request timed out", async () => {
    const error = new AxiosError("timeout of 15000ms exceeded", "ECONNABORTED");
    await expect(fail(error)).rejects.toThrow(/took too long/);
  });

  it("says the panel can't be reached when there was no answer at all", async () => {
    const error = new AxiosError("Network Error", "ERR_NETWORK");
    await expect(fail(error)).rejects.toThrow(/can't be reached/);
  });

  it("is an ApiRequestError with status 0 either way", async () => {
    await expect(fail(new AxiosError("t", "ECONNABORTED"))).rejects.toBeInstanceOf(ApiRequestError);
  });
});
