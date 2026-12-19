// Monta e assina os boletins de avisos do MedPronto e do CliniCar. Roda no GitHub Actions (.github/workflows/boletim.yml).
// A chave privada fica SÓ no segredo do repositório (AVISOS_CHAVE_PRIVADA); ninguém precisa guardá-la.
//
// Entradas:
//   fonte/avisos.json      — avisos APROVADOS pelo Junior ({ "avisos": [...] })
//   rascunhos/<id>.json    — avisos que o monitor de normas preparou e ainda não foram aprovados:
//                            { "aviso": {...}, "relatado_em": "AAAA-MM-DD", "descartado": false }
// Saída (publicada), lida pelas clínicas a cada 6 h:
//   avisos.json + avisos.json.sig                  — MedPronto (igual a antes)
//   clinicar/avisos.json + clinicar/avisos.json.sig — CliniCar (série própria, mesma chave)
//
// Para qual sistema vai cada aviso: campo opcional "sistemas": ["medpronto"], ["clinicar"] ou os dois.
// Sem o campo = só MedPronto (como sempre foi). O campo não sai no arquivo publicado.
// Cada sistema tem as suas regras: o MedPronto aceita publico todos|medicos|admin; o CliniCar aceita
// também o conselho (crm, cro, crp, crefito, crfa, crn, prescreve) e o recurso assinatura_atestado.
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
const SAIDA_CLINICAR = path.join(RAIZ, "clinicar", "avisos.json");
const DIA = 86_400_000;
const agora = new Date(process.env.BOLETIM_AGORA || Date.now());

const SEV = ["grave", "atencao", "info"];
const SISTEMAS = ["medpronto", "clinicar"];
const REGRAS = {
  medpronto: {
    pub: ["todos", "medicos", "admin"],
    recursos: ["assinatura_receita", "receita_controlada", "sncr_numeros", "whatsapp_documentos"],
    conselhos: false,
  },
  clinicar: {
    pub: ["todos", "admin", "medicos", "crm", "cro", "crp", "crefito", "crfa", "crn", "prescreve"],
    recursos: ["assinatura_receita", "assinatura_atestado", "receita_controlada", "sncr_numeros", "whatsapp_documentos"],
    conselhos: true,
  },
};
const CONSELHOS = ["CRM", "CRO", "CRP", "CREFITO", "CRFA", "CRN"];
const CONFIGS = ["sncr_api_treinamento", "sncr_api_producao"];

/** Para quais sistemas vai o aviso (sem o campo = só MedPronto, como sempre foi). */
export function sistemasDoAviso(a) {
  return Array.isArray(a?.sistemas) && a.sistemas.length ? a.sistemas : ["medpronto"];
}

/** O aviso como sai no arquivo publicado: sem o campo "sistemas". */
function semSistemas(a) {
  if (!("sistemas" in a)) return a;
  const { sistemas: _s, ...resto } = a;
  return resto;
}

export function conferirAviso(a, q = `aviso ${a?.id ?? "sem id"}`) {
  const p = [];
  if (a.sistemas !== undefined) {
    if (!Array.isArray(a.sistemas) || !a.sistemas.length || a.sistemas.some((x) => !SISTEMAS.includes(x))) {
      p.push(`${q}: sistemas = lista com ${SISTEMAS.join(" e/ou ")}`);
      return p;
    }
  }
  for (const sis of sistemasDoAviso(a)) p.push(...conferirNoSistema(a, sis, sistemasDoAviso(a).length > 1 ? `${q} (${sis})` : q));
  return p;
}

function conferirNoSistema(a, sis, q) {
  const R = REGRAS[sis];
  const p = [];
  if (!/^[a-z0-9][a-z0-9._-]{2,80}$/i.test(a.id ?? "")) p.push(`${q}: id inválido (letras, números, . _ -)`);
  if (String(a.id).startsWith("local.")) p.push(`${q}: id "local." é reservado`);
  if (!SEV.includes(a.severidade)) p.push(`${q}: severidade = grave | atencao | info`);
  if (!R.pub.includes(a.publico)) p.push(`${q}: publico = ${R.pub.join(" | ")}`);
  if (a.conselhos !== undefined) {
    if (!R.conselhos) p.push(`${q}: "conselhos" só vale no CliniCar`);
    else if (!Array.isArray(a.conselhos) || a.conselhos.some((c) => !CONSELHOS.includes(String(c).toUpperCase())))
      p.push(`${q}: conselhos = lista com ${CONSELHOS.join(", ")}`);
  }
  if (!a.orgao) p.push(`${q}: falta orgao`);
  if (!a.titulo || a.titulo.length > 160) p.push(`${q}: titulo obrigatório (até 160)`);
  if (typeof a.texto !== "string" || a.texto.length > 4000) p.push(`${q}: texto obrigatório (até 4000)`);
  if (a.link && !/^https?:\/\//.test(a.link)) p.push(`${q}: link tem de começar com http`);
  for (const ac of a.acoes ?? []) {
    if (ac.tipo === "bloquear") {
      if (!R.recursos.includes(ac.recurso) || !ac.mensagem) p.push(`${q}: bloquear precisa de recurso (${R.recursos.join(", ")}) e mensagem`);
    } else if (ac.tipo === "desbloquear") {
      if (!R.recursos.includes(ac.recurso)) p.push(`${q}: desbloquear com recurso inválido`);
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
  const doSistema = (sis) => avisos.filter((a) => sistemasDoAviso(a).includes(sis)).map(semSistemas);
  // "avisos" continua sendo o do MedPronto (quem chamava montar() antes não muda).
  return { avisos: doSistema("medpronto"), avisosClinicar: doSistema("clinicar"), rascunhosAlterados };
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
  const { avisos, avisosClinicar, rascunhosAlterados } = montar();
  publicar(SAIDA, avisos, pem, "MedPronto");
  publicar(SAIDA_CLINICAR, avisosClinicar, pem, "CliniCar");
  if (rascunhosAlterados.length) console.log(`Preliminares publicados: ${rascunhosAlterados.join(", ")}`);
}

/** Grava e assina um boletim. Só gera série nova se algo mudou (a rotina roda de 3 em 3 horas). */
export function publicar(saida, avisos, pem, nome) {
  const atual = lerJson(saida, null);
  if (atual && JSON.stringify(atual.avisos) === JSON.stringify(avisos) && fs.existsSync(`${saida}.sig`)) {
    console.log(`${nome}: nada mudou (boletim n.º ${atual.serie}).`);
    return false;
  }
  const boletim = { formato: 1, serie: (Number(atual?.serie) || 0) + 1, emitido_em: agora.toISOString(), avisos };
  const bytes = Buffer.from(JSON.stringify(boletim, null, 2) + "\n", "utf8");
  fs.mkdirSync(path.dirname(saida), { recursive: true });
  fs.writeFileSync(saida, bytes);
  fs.writeFileSync(`${saida}.sig`, assinar(bytes, pem) + "\n");
  console.log(`${nome}: boletim n.º ${boletim.serie} assinado: ${avisos.length} aviso(s).`);
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    principal();
  } catch (e) {
    console.error(`::error::${String(e.message).replace(/\n/g, "%0A")}`);
    process.exit(1);
  }
}
