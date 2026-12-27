import { isAxiosError, type AxiosResponse } from "axios";
import type { z } from "zod";
import { apiErrorSchema, apiSuccessSchema, type ApiErrorBody } from "./contracts";

/** The API answered with an error envelope (or no answer at all: status 0). */
export class ApiRequestError extends Error {
  override readonly name = "ApiRequestError";

  constructor(
    readonly status: number,
    message: string,
    readonly body?: ApiErrorBody,
  ) {
    super(message);
  }

  /** Numeric error code from the API, when there is one. */
  get code(): number | undefined {
    return this.body?.data.code;
  }
}

/** The API answered, but not in the shape this client expects. */
export class ApiContractError extends Error {
  override readonly name = "ApiContractError";
}

function toRequestError(error: unknown): ApiRequestError {
  if (!isAxiosError(error)) return new ApiRequestError(0, "Something went wrong. Try again.");
  // Axios gave up waiting: the panel is up but the server is slow to answer,
  // which "can't be reached" would wrongly blame on the connection.
  if (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT") {
    return new ApiRequestError(0, "The server took too long to answer. Try again in a moment; if it keeps happening, check Logs.");
  }
  if (!error.response) return new ApiRequestError(0, "The panel can't be reached. Check your connection.");
  const body = apiErrorSchema.safeParse(error.response.data);
  return new ApiRequestError(
    error.response.status,
    body.success ? body.data.message : "Something went wrong. Try again.",
    body.success ? body.data : undefined,
  );
}

async function send(request: Promise<AxiosResponse<unknown>>): Promise<unknown> {
  try {
    const response = await request;
    return response.data;
  } catch (error: unknown) {
    throw toRequestError(error);
  }
}

/** Sends a request, checks the success envelope and returns its `data`. */
export async function requestData<T extends z.ZodType>(
  request: Promise<AxiosResponse<unknown>>,
  dataSchema: T,
): Promise<z.infer<T>> {
  const envelope = apiSuccessSchema.safeParse(await send(request));
  if (!envelope.success) throw new ApiContractError("The panel sent an unexpected response.");
  const data = dataSchema.safeParse(envelope.data.data);
  if (!data.success) throw new ApiContractError("The panel sent an unexpected response.");
  return data.data;
}

/** For the few endpoints that skip the envelope (health probes). */
export async function requestRaw<T extends z.ZodType>(
  request: Promise<AxiosResponse<unknown>>,
  schema: T,
): Promise<z.infer<T>> {
  const parsed = schema.safeParse(await send(request));
  if (!parsed.success) throw new ApiContractError("The panel sent an unexpected response.");
  return parsed.data;
}
