// Testes do relógio do Worker. Correr: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../conta-worker/worker.js", import.meta.url), "utf8");
const { default: worker } = await import("data:text/javascript;base64," + Buffer.from(src).toString("base64"));

async function corre(iso, ultimo, env = { GH_TOKEN: "t" }, estado = 204) {
  const pedidos = [], original = globalThis.fetch;
  globalThis.fetch = async (url, o = {}) => {
    pedidos.push({ url: String(url), ...o });
    if (String(url).includes("api.github.com")) return new Response(null, { status: estado });
    return new Response(`[\n  {\n    "date": "${ultimo}",\n    "nums": [1]`, { status: 200 });
  };
  try { await worker.scheduled({ scheduledTime: Date.parse(iso) }, env, {}); }
  finally { globalThis.fetch = original; }
  return pedidos.filter((p) => p.url.includes("api.github.com"));
}

test("na noite do sorteio, sem resultado guardado, pede a atualização", async () => {
  const p = await corre("2026-12-29T20:50:00Z", "2026-12-25");
  assert.equal(p.length, 1);
  assert.equal(p[0].method, "POST");
  assert.match(p[0].url, /LDinisPT\/euromilhoes-api\/actions\/workflows\/update\.yml\/dispatches$/);
  assert.equal(JSON.parse(p[0].body).ref, "main");
});
test("se o sorteio de hoje já está guardado, não pede", async () => {
  assert.equal((await corre("2026-12-29T21:10:00Z", "2026-12-29")).length, 0);
});
test("antes das 20h30 de Lisboa não pede (inverno)", async () => {
  assert.equal((await corre("2026-12-29T19:50:00Z", "2026-12-25")).length, 0);
});
test("no verão conta a hora de Lisboa e não a UTC", async () => {
  assert.equal((await corre("2027-07-06T19:50:00Z", "2027-07-02")).length, 1);
  assert.equal((await corre("2027-07-06T19:10:00Z", "2027-07-02")).length, 0);
});
test("depois da meia-noite de Lisboa já não é dia de sorteio", async () => {
  assert.equal((await corre("2027-07-06T23:10:00Z", "2027-07-02")).length, 0);
});
test("sem chave do GitHub não faz nada", async () => {
  assert.equal((await corre("2026-12-29T20:50:00Z", "2026-12-25", {})).length, 0);
});
test("se o GitHub recusar, dá erro visível", async () => {
  await assert.rejects(corre("2026-12-29T20:50:00Z", "2026-12-25", { GH_TOKEN: "t" }, 401), /401/);
});

async function pede(key, estado = 204) {
  const original = globalThis.fetch; let n = 0;
  globalThis.fetch = async () => { n++; return new Response(null, { status: estado }); };
  try {
    const r = await worker.fetch(new Request("https://w/push/atualizar", { method: "POST", body: JSON.stringify({ key }) }), { PUSH_SECRET: "s", GH_TOKEN: "t" });
    return [r.status, n];
  } finally { globalThis.fetch = original; }
}
test("arrancar à mão exige a chave do servidor", async () => {
  assert.deepEqual(await pede("errada"), [403, 0]);
  assert.deepEqual(await pede(undefined), [403, 0]);
  assert.deepEqual(await pede("s"), [200, 1]);
  assert.deepEqual(await pede("s", 403), [502, 1]);
});
