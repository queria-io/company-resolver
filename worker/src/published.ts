// The build reads only the released index, never a candidate in the build directory.
type ReleaseEnv = { ASSETS?: Fetcher; SDB_PUBLISHED_TOKEN?: string };
const headers = { "Cache-Control": "private, no-store" };
const reject = (status: number) => new Response(null, { status, headers });

export async function publishedFile(request: Request, env: ReleaseEnv) {
  const { ASSETS, SDB_PUBLISHED_TOKEN: token } = env;
  const path = new URL(request.url).pathname.slice("/_sdb/".length);
  if (
    !token ||
    !ASSETS ||
    request.method !== "GET" ||
    !/^data\/(version\.json|[a-f0-9]{16}\/parquet(?:\/[a-zA-Z0-9_-]+){2,5}\.parquet)$/.test(path)
  )
    return reject(404);
  const encoder = new TextEncoder();
  const auth = encoder.encode(request.headers.get("authorization") ?? "");
  const expected = encoder.encode("Bearer " + token);
  if (auth.length !== expected.length || !crypto.subtle.timingSafeEqual(auth, expected))
    return reject(404);
  const asset = (key: string) => ASSETS.fetch(new Request("https://assets.local/" + key));
  const manifest = await asset("data/version.json");
  if (manifest.status !== 200) return reject(503);
  const body = await manifest.text();
  const { revision } = JSON.parse(body);
  if (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision)) return reject(503);
  const etag = '"' + revision + '"';
  const responseHeaders = { ...headers, ETag: etag };
  if (path === "data/version.json")
    return new Response(body, {
      headers: { ...responseHeaders, "Content-Type": "application/json" },
    });
  if (request.headers.get("if-match") !== etag) return reject(412);
  const file = await asset(path);
  if (file.status === 404) return new Response(null, { status: 204, headers: responseHeaders });
  if (file.status !== 200) return reject(503);
  return new Response(file.body, { headers: responseHeaders });
}
