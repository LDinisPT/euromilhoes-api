// Envia a notificação (push-msg.json) para todos os dispositivos subscritos.
// Corre no GitHub Actions só quando houve sorteio novo. Segredos vêm do ambiente.
const webpush = require("web-push");
const fs = require("fs");
const path = require("path");

const PUB = process.env.VAPID_PUBLIC;
const PRIV = process.env.VAPID_PRIVATE;
const SUBJECT = process.env.VAPID_SUBJECT || "mailto:luisfmdinis@gmail.com";
const SECRET = process.env.PUSH_SECRET;
const WORKER = process.env.WORKER_URL || "https://euromilhoes-conta.luisfmdinis.workers.dev";

// Uma falha passageira da rede não pode custar o aviso deste sorteio.
async function listarSubscricoes() {
  const TENTATIVAS = 4, ESPERA_MS = 5000;
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(`${WORKER}/push/list?key=${encodeURIComponent(SECRET)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      console.log(`Nao consegui listar subscricoes (tentativa ${i}):`, e.message);
      if (i === TENTATIVAS) return null;
      await new Promise((r) => setTimeout(r, ESPERA_MS * i));
    }
  }
}

(async () => {
  const msgPath = path.join(__dirname, "..", "push-msg.json");
  if (!fs.existsSync(msgPath)) { console.log("Sem mensagem — nada a enviar."); return; }
  if (!PUB || !PRIV || !SECRET) { console.log("Faltam segredos VAPID/PUSH — nao envio."); process.exitCode = 1; return; }

  webpush.setVapidDetails(SUBJECT, PUB, PRIV);
  const payload = fs.readFileSync(msgPath, "utf8");

  const subs = await listarSubscricoes();
  if (!subs) { process.exitCode = 1; return; }
  console.log(`A enviar para ${subs.length} dispositivo(s)...`);

  let ok = 0, removidas = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification(s.sub, payload, { urgency: "high", TTL: 24 * 3600 });
      ok++;
    } catch (e) {
      const code = e.statusCode || 0;
      if (code === 404 || code === 410) {
        await fetch(`${WORKER}/push/remove`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: SECRET, name: s.name }),
        }).catch((erro) => console.log("Nao removi uma expirada:", erro.message));
        removidas++;
      } else {
        console.log("Falha num envio:", code, String(e.body || e.code || "").slice(0, 80));
      }
    }
  }
  console.log(`Enviados: ${ok}. Subscricoes expiradas removidas: ${removidas}.`);
})();
