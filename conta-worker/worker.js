// API do Turno A — guarda na nuvem (Cloudflare KV):
//  • Conta (raiz):  GET devolve o JSON; POST grava (só com PIN).
//  • Notificações:  /push/subscribe (POST) guarda a subscrição de um telemóvel;
//                   /push/list (GET, com ?key=SECRET) devolve todas (só o servidor);
//                   /push/remove (POST, com key=SECRET) apaga uma expirada;
//                   /push/atualizar (POST, com key=SECRET) arranca já a atualização.
//  • Relógio (cron): nas noites de sorteio pede ao GitHub a atualização, que envia os avisos.
// Segredos do Worker: env.PIN (Conta), env.PUSH_SECRET (listar/limpar subscrições)
// e env.GH_TOKEN (só pode arrancar as Actions do repositório).

const REPO = "LDinisPT/euromilhoes-api";
const DEPOIS_DO_SORTEIO = "20:30"; // hora de Lisboa

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });
}

async function sha(s) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 24);
}

// Uma página antiga ainda aberta não pode voltar a um ano já fechado nem apagar o arquivo.
function recua(atual, novo) {
  if (!atual || !atual.ano) return false;
  if (!novo || !(novo.ano >= atual.ano)) return true;
  return Object.keys(atual.arquivo || {}).some((ano) => !(novo.arquivo || {})[ano]);
}

function agoraEmLisboa(ms) {
  // sv-SE dá "2026-12-29 20:50"
  const [data, hora] = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Lisbon", dateStyle: "short", timeStyle: "short",
  }).format(new Date(ms)).split(" ");
  return { data, hora };
}

// Data do último sorteio guardado: o ficheiro vem do mais recente para o mais antigo.
async function ultimoSorteio() {
  const r = await fetch(`https://raw.githubusercontent.com/${REPO}/main/data/draws.json`);
  if (!r.ok) throw new Error(`draws.json: ${r.status}`);
  // Lê só o início, para não gastar o tempo do Worker com o histórico todo.
  const leitor = r.body.getReader(), texto = new TextDecoder();
  let inicio = "";
  while (inicio.length < 2000) {
    const { done, value } = await leitor.read();
    if (done) break;
    inicio += texto.decode(value, { stream: true });
    const m = inicio.match(/"date":\s*"(\d{4}-\d{2}-\d{2})"/);
    if (m) { await leitor.cancel(); return m[1]; }
  }
  throw new Error("draws.json sem data");
}

async function pedirAtualizacao(token) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/update.yml/dispatches`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "cloudflare-worker",
    },
    body: JSON.stringify({ ref: "main" }),
  });
  if (!r.ok) throw new Error(`GitHub recusou a atualização: ${r.status}`);
}

export default {
  async scheduled(event, env) {
    const { data, hora } = agoraEmLisboa(event.scheduledTime);
    const dia = new Date(data + "T12:00:00Z").getUTCDay();
    if ((dia !== 2 && dia !== 5) || hora < DEPOIS_DO_SORTEIO) return;
    if (!env.GH_TOKEN) { console.log("Falta o segredo GH_TOKEN."); return; }
    if ((await ultimoSorteio()) >= data) return;
    await pedirAtualizacao(env.GH_TOKEN);
  },

  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
    const url = new URL(request.url);
    const path = url.pathname;

    // ── Notificações (Web Push) ──
    if (path === "/push/subscribe" && request.method === "POST") {
      let sub;
      try { sub = await request.json(); } catch { return json({ error: "json" }, 400); }
      if (!sub || !sub.endpoint) return json({ error: "sem endpoint" }, 400);
      await env.CONTA.put("push:" + (await sha(sub.endpoint)), JSON.stringify(sub));
      return json({ ok: true });
    }
    if (path === "/push/list" && request.method === "GET") {
      if (url.searchParams.get("key") !== env.PUSH_SECRET) return json({ error: "nao autorizado" }, 403);
      const out = [];
      let cursor;
      do {
        const l = await env.CONTA.list({ prefix: "push:", cursor });
        for (const k of l.keys) {
          const v = await env.CONTA.get(k.name);
          if (v) out.push({ name: k.name, sub: JSON.parse(v) });
        }
        cursor = l.cursor;
        if (l.list_complete) break;
      } while (cursor);
      return json(out);
    }
    if (path === "/push/remove" && request.method === "POST") {
      let b;
      try { b = await request.json(); } catch { return json({ error: "json" }, 400); }
      if (b.key !== env.PUSH_SECRET) return json({ error: "nao autorizado" }, 403);
      if (b.name) await env.CONTA.delete(b.name);
      return json({ ok: true });
    }

    // Arranca já a atualização: serve para confirmar que o GH_TOKEN funciona.
    if (path === "/push/atualizar" && request.method === "POST") {
      let b;
      try { b = await request.json(); } catch { return json({ error: "json" }, 400); }
      if (!env.PUSH_SECRET || !b || b.key !== env.PUSH_SECRET) return json({ error: "nao autorizado" }, 403);
      if (!env.GH_TOKEN) return json({ error: "falta GH_TOKEN" }, 500);
      try { await pedirAtualizacao(env.GH_TOKEN); } catch (e) { return json({ error: e.message }, 502); }
      return json({ ok: true });
    }

    // ── Conta (raiz) ──
    if (request.method === "GET") {
      const data = await env.CONTA.get("conta");
      return new Response(data || "null", {
        headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
      });
    }
    if (request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "json inválido" }, 400); }
      if (!env.PIN) return json({ error: "PIN não configurado no servidor" }, 500);
      if (!body || String(body.pin) !== String(env.PIN)) return json({ error: "PIN errado" }, 403);
      if (typeof body.data === "undefined") return json({ error: "sem dados" }, 400);
      const atual = JSON.parse((await env.CONTA.get("conta")) || "null");
      if (recua(atual, body.data)) return json({ error: "dados desatualizados" }, 409);
      await env.CONTA.put("conta", JSON.stringify(body.data));
      return json({ ok: true });
    }

    return json({ error: "método não permitido" }, 405);
  },
};
