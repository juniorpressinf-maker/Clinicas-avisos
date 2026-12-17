// Monta e assina o boletim de avisos do MedPronto. Roda no GitHub Actions (.github/workflows/boletim.yml).
// A chave privada fica SÓ no segredo do repositório (AVISOS_CHAVE_PRIVADA); ninguém precisa guardá-la.
//
// Entradas:
//   fonte/avisos.json      — avisos APROVADOS pelo Junior ({ "avisos": [...] })
//   rascunhos/<id>.json    — avisos que o monitor de normas preparou e ainda não foram aprovados:
//                            { "aviso": {...}, "relatado_em": "AAAA-MM-DD", "descartado": false }
// Saída (publicada): avisos.json + avisos.json.sig (lidos pelas clínicas a cada 6 h).
//
// Preliminar automático: rascunho sem resposta há 3 dias (1 dia se a norma vale em menos de 7 dias)
// sai como ATENÇÃO "[Preliminar]", sem ações (não bloqueia nada). Quando aprovado, a versão final
// (mesmo id) substitui. Rascunho descartado que já saiu como preliminar é revogado.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = process.env.BOLETIM_RAIZ || process.cwd();
const FONTE = path.join(RAIZ, "fonte", "avisos.json");
const RASCUNHOS = path.join(RAIZ, "rascunhos");
const SAIDA = path.join(RAIZ, "avisos.json");
const DIA = 86_400_000;
const agora = new Date(process.env.BOLETIM_AGORA || Date.now());

const SEV = ["grave", "atencao", "info"];
const PUB = ["todos", "medicos", "admin"];
const RECURSOS = ["assinatura_receita", "receita_controlada", "sncr_numeros", "whatsapp_documentos"];
const CONFIGS = ["sncr_api_treinamento", "sncr_api_producao"];

export function conferirAviso(a, q = `aviso ${a?.id ?? "sem id"}`) {
  const p = [];
  if (!/^[a-z0-9][a-z0-9._-]{2,80}$/i.test(a.id ?? "")) p.push(`${q}: id inválido (letras, números, . _ -)`);
  if (String(a.id).startsWith("local.")) p.push(`${q}: id "local." é reservado`);
  if (!SEV.includes(a.severidade)) p.push(`${q}: severidade = grave | atencao | info`);
  if (!PUB.includes(a.publico)) p.push(`${q}: publico = todos | medicos | admin`);
  if (!a.orgao) p.push(`${q}: falta orgao`);
  if (!a.titulo || a.titulo.length > 160) p.push(`${q}: titulo obrigatório (até 160)`);
  if (typeof a.texto !== "string" || a.texto.length > 4000) p.push(`${q}: texto obrigatório (até 4000)`);
  if (a.link && !/^https?:\/\//.test(a.link)) p.push(`${q}: link tem de começar com http`);
  for (const ac of a.acoes ?? []) {
    if (ac.tipo === "bloquear") {
      if (!RECURSOS.includes(ac.recurso) || !ac.mensagem) p.push(`${q}: bloquear precisa de recurso (${RECURSOS.join(", ")}) e mensagem`);
    } else if (ac.tipo === "desbloquear") {
      if (!RECURSOS.includes(ac.recurso)) p.push(`${q}: desbloquear com recurso inválido`);
    } else if (ac.tipo === "config") {
      if (!CONFIGS.includes(ac.chave)) p.push(`${q}: config só aceita ${CONFIGS.join(", ")}`);
    } else p.push(`${q}: ação desconhecida ${ac.tipo}`);
  }
  return p;
}

/** Prazo do preliminar: 3 dias; 1 dia se a vigência/prazo cai em menos de 7 dias. */
export function prazoPreliminar(r) {
  const base = Date.parse(r.relatado_em);
  if (!Number.isFinite(base)) return null;
  const datas = [r.aviso?.vigencia_em, r.aviso?.prazo].map((d) => Date.parse(d ?? "")).filter(Number.isFinite);
  const urgente = datas.some((d) => d - base < 7 * DIA);
  return new Date(base + (urgente ? 1 : 3) * DIA);
}

export function versaoPreliminar(a) {
  const titulo = `[Preliminar] ${a.titulo}`.slice(0, 160);
  return {
    ...a,
    severidade: a.severidade === "info" ? "info" : "atencao",
    titulo,
    texto: `${a.texto}\n\nAviso PRELIMINAR, gerado automaticamente pelo monitor de normas e ainda não revisado pela PRESS INFORMATICA. Confira a norma no link.`.slice(0, 4000),
    acoes: [],
  };
}

function lerJson(f, padrao) {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return padrao;
    throw new Error(`${path.relative(RAIZ, f)}: ${e.message}`);
  }
}

export function montar() {
  const fonte = lerJson(FONTE, { avisos: [] });
  if (!Array.isArray(fonte.avisos)) throw new Error("fonte/avisos.json: falta a lista avisos");
  const problemas = [];
  const ids = new Set();
  for (const a of fonte.avisos) {
    problemas.push(...conferirAviso(a, `fonte: ${a.id}`));
    if (ids.has(a.id)) problemas.push(`fonte: id repetido ${a.id}`);
    ids.add(a.id);
  }

  const avisos = [...fonte.avisos];
  const rascunhosAlterados = [];
  const arquivos = fs.existsSync(RASCUNHOS) ? fs.readdirSync(RASCUNHOS).filter((f) => f.endsWith(".json")) : [];
  for (const f of arquivos.sort()) {
    const arq = path.join(RASCUNHOS, f);
    const r = lerJson(arq, null);
    if (!r?.aviso) {
      problemas.push(`rascunhos/${f}: falta "aviso"`);
      continue;
    }
    const a = r.aviso;
    if (ids.has(a.id)) continue; // já aprovado (a versão da fonte vale)
    const p = conferirAviso(a, `rascunhos/${f}`);
    if (p.length) {
      problemas.push(...p);
      continue;
    }
    if (r.descartado) {
      // Já saiu como preliminar? Avisa as clínicas que foi retirado.
      if (r.preliminar_publicado_em) avisos.push({ ...versaoPreliminar(a), revogado: true });
      continue;
    }
    const prazo = prazoPreliminar(r);
    if (prazo && agora >= prazo) {
      avisos.push(versaoPreliminar(a));
      if (!r.preliminar_publicado_em) {
        r.preliminar_publicado_em = agora.toISOString();
        fs.writeFileSync(arq, JSON.stringify(r, null, 2) + "\n");
        rascunhosAlterados.push(f);
      }
    }
    ids.add(a.id);
  }
  if (problemas.length) throw new Error(`Corrija antes de publicar:\n - ${problemas.join("\n - ")}`);
  return { avisos, rascunhosAlterados };
}

export function assinar(bytes, pem) {
  const chave = crypto.createPrivateKey(pem);
  const sig = crypto.sign(null, bytes, chave);
  if (!crypto.verify(null, bytes, crypto.createPublicKey(chave), sig)) throw new Error("assinatura não conferiu");
  return sig.toString("base64");
}

function principal() {
  const pem = process.env.AVISOS_CHAVE_PRIVADA;
  if (!pem || !pem.includes("PRIVATE KEY")) {
    throw new Error("Segredo AVISOS_CHAVE_PRIVADA não configurado no repositório (rode \"Publicar avisos.bat\" no PC uma vez).");
  }
  const { avisos, rascunhosAlterados } = montar();
  const atual = lerJson(SAIDA, null);
  // Só gera série nova se algo mudou (a rotina roda de 3 em 3 horas).
  if (atual && JSON.stringify(atual.avisos) === JSON.stringify(avisos) && fs.existsSync(`${SAIDA}.sig`)) {
    console.log(`Nada mudou (boletim n.º ${atual.serie}).`);
    return;
  }
  const boletim = { formato: 1, serie: (Number(atual?.serie) || 0) + 1, emitido_em: agora.toISOString(), avisos };
  const bytes = Buffer.from(JSON.stringify(boletim, null, 2) + "\n", "utf8");
  fs.writeFileSync(SAIDA, bytes);
  fs.writeFileSync(`${SAIDA}.sig`, assinar(bytes, pem) + "\n");
  console.log(`Boletim n.º ${boletim.serie} assinado: ${avisos.length} aviso(s).`);
  if (rascunhosAlterados.length) console.log(`Preliminares publicados: ${rascunhosAlterados.join(", ")}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    principal();
  } catch (e) {
    console.error(`::error::${String(e.message).replace(/\n/g, "%0A")}`);
    process.exit(1);
  }
}
