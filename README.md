# Avisos de normas — MedPronto e CliniCar (PRESS INFORMATICA)

Lido automaticamente pelas instalações do MedPronto (e, no futuro, do CliniCar em `clinicar/`) (a cada 6 horas). **Não edite `avisos.json` à mão.**

- `fonte/avisos.json` — avisos aprovados pela PRESS INFORMATICA.
- `rascunhos/` — avisos preparados pelo monitor de normas, aguardando aprovação. Sem resposta em 3 dias
  (1 dia se a norma vale em menos de 7 dias) saem como **preliminar** (atenção, sem bloquear nada).
- `avisos.json` + `avisos.json.sig` — boletim publicado, assinado (Ed25519) pelo GitHub Actions com o
  segredo `AVISOS_CHAVE_PRIVADA`. As clínicas só aceitam se a assinatura conferir.
- `chave-publica.pem` — a chave que vai dentro do MedPronto.

Aprovar: no Claude (celular ou PC) — "publica o aviso <id>". Dispensar: "descarta o aviso <id>".
