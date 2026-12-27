import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { fetchYear } from "../lib/helius";
import { rpcConnection } from "../lib/pools";

const WALLET = "Ect87LPJPhWad9AjDmECHpdiKG54mxkULgqXRLkFhtZ";
const saved = { url: process.env.SOLANA_RPC_URL, key: process.env.SOLANA_RPC_KEY };

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

describe("the key for the RPC proxy", () => {
  let server: Server;
  let received: IncomingHttpHeaders[] = [];

  before(async () => {
    server = createServer((request, response) => {
      received.push(request.headers);
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        const { id, method } = JSON.parse(body) as { id: unknown; method: string };
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ jsonrpc: "2.0", id, result: method === "getSlot" ? 1 : { data: [] } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    process.env.SOLANA_RPC_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    received = [];
  });

  after(() => {
    server.closeAllConnections();
    server.close();
    restore("SOLANA_RPC_URL", saved.url);
    restore("SOLANA_RPC_KEY", saved.key);
  });

  it("goes with history requests", async () => {
    process.env.SOLANA_RPC_KEY = " test-key ";
    await fetchYear(WALLET, 2024, null);
    assert.deepEqual(received.map((headers) => headers["x-rpc-key"]), ["test-key"]);
  });

  it("goes with account requests", async () => {
    process.env.SOLANA_RPC_KEY = "test-key";
    await rpcConnection().getSlot();
    assert.deepEqual(received.map((headers) => headers["x-rpc-key"]), ["test-key"]);
  });

  it("is left out when it is not set", async () => {
    delete process.env.SOLANA_RPC_KEY;
    await fetchYear(WALLET, 2024, null);
    await rpcConnection().getSlot();
    assert.deepEqual(received.map((headers) => "x-rpc-key" in headers), [false, false]);
  });
});
