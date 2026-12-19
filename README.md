# Avisos de normas — MedPronto e CliniCar (PRESS INFORMATICA)

Lido automaticamente pelas instalações do MedPronto (`avisos.json`) e do CliniCar (`clinicar/avisos.json`), a cada 6 horas. **Não edite os `avisos.json` à mão.**

- `fonte/avisos.json` — avisos aprovados pela PRESS INFORMATICA.
- `rascunhos/` — avisos preparados pelo monitor de normas, aguardando aprovação. Sem resposta em 3 dias
  (1 dia se a norma vale em menos de 7 dias) saem como **preliminar** (atenção, sem bloquear nada).
- `avisos.json` + `avisos.json.sig` — boletim do MedPronto; `clinicar/avisos.json` + `.sig` — boletim do CliniCar (série própria). Publicados, assinado (Ed25519) pelo GitHub Actions com o
  segredo `AVISOS_CHAVE_PRIVADA`. As clínicas só aceitam se a assinatura conferir.
- `chave-publica.pem` — a chave que vai dentro do MedPronto e do CliniCar (a mesma).

**Para qual sistema vai cada aviso:** campo `"sistemas"` no aviso — `["medpronto"]`, `["clinicar"]` ou os dois.
Sem o campo, vai **só para o MedPronto** (como sempre foi). No CliniCar, `publico` aceita também o conselho
(`crm`, `cro`, `crp`, `crefito`, `crfa`, `crn`, `prescreve`) e o bloqueio `assinatura_atestado` (atestado e ASO).
Aviso para os dois tem de passar nas regras dos dois (ex.: `publico: "cro"` só no CliniCar).

Aprovar: no Claude (celular ou PC) — "publica o aviso <id>". Dispensar: "descarta o aviso <id>".
