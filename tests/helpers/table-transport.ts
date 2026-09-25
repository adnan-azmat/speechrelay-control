import { createRequire } from "node:module";
import { TableClient } from "@azure/data-tables";

// The SDK's own request and header types, reached through TableClient because
// @azure/core-rest-pipeline is only a transitive dependency here.
type HttpClient = NonNullable<
  NonNullable<ConstructorParameters<typeof TableClient>[2]>["httpClient"]
>;
type PipelineRequest = Parameters<HttpClient["sendRequest"]>[0];
type HttpHeaders = Awaited<ReturnType<HttpClient["sendRequest"]>>["headers"];

export type Reply =
  | { status: number; body?: unknown; headers?: Record<string, string> }
  | { throws: unknown };

const tables = createRequire(import.meta.url).resolve("@azure/data-tables");
const { createHttpHeaders } = createRequire(tables)(
  "@azure/core-rest-pipeline",
) as { createHttpHeaders(raw: Record<string, string>): HttpHeaders };

/**
 * The installed Azure Table client over an offline transport: every request
 * the SDK would send is recorded and answered by `reply`, so its errors, paging
 * and serialisation are the real ones. Retries are off, so a failure is
 * answered once and a test never waits on the SDK's backoff. A reply may be a
 * promise, so a test can hold a page open until the request is aborted.
 */
export function offlineTableClient(
  reply: (request: PipelineRequest, index: number) => Reply | Promise<Reply>,
) {
  const requests: PipelineRequest[] = [];
  const client = new TableClient("https://offline.invalid", "keys", {
    retryOptions: { maxRetries: 0 },
    httpClient: {
      async sendRequest(request) {
        const index = requests.length;
        requests.push(request);
        const answer = await reply(request, index);
        if ("throws" in answer) throw answer.throws;
        return {
          request,
          status: answer.status,
          headers: createHttpHeaders({
            "content-type": "application/json",
            ...answer.headers,
          }),
          bodyAsText:
            answer.body === undefined ? "" : JSON.stringify(answer.body),
        };
      },
    },
  });
  return { client, requests };
}

/** The error body Azure Table answers with, carrying `text` as its message. */
export function tableError(code: string, text: string) {
  return { "odata.error": { code, message: { lang: "en-US", value: text } } };
}
