# Benchmark Web — 5 Repositórios Mainstream (Modo Agêntico)

Consolidação empírica de **21 casos** executados na branch `refactor/cleanup-dead-code` com o modelo `deepseek-flash` (API DeepSeek), modo `agent` padrão (`max_turns = 16`, `max_commits = 50`, leitura Git *lazy* sobre *bare clones* com `ref` fixado).

- **Definição dos casos (com SHAs fixados):** [`web-benchmark-cases.csv`](./web-benchmark-cases.csv)
- **Resultados estruturados (21 execuções):** [`web-benchmark-results.csv`](./web-benchmark-results.csv)

---

## 1. Resumo Executivo

| Recorte | Casos | Concluídos | Aprovados na expectativa | Tempo médio | Tokens médios | Turnos médios | Retries de citação | Skills `supported` | Citações verificadas no Git |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Positivos** (`code_contributor`) | 9 | 8 *(88,9%)* | 8 / 9 | 50,79s | 201.620 | 11,88 | 15 | 87 | 188 *(100%)* |
| **Controles negativos** (`css`/`docs`/`config`/`ci`) | 12 | 12 *(100%)* | **12 / 12** | **6,42s** | **23.938** | **3,25** | 0 | **0** | 10 *(100%)* |
| **Total** | **21** | **20 *(95,2%)*** | **20 / 21** | **24,17s** | **95.011** | **6,70** | **15** | **87** | **198 *(100%)*** |

---

## 2. Perfil de Escala e Ingestão dos Repositórios

| Repositório | Tamanho *bare* | Commits alcançáveis | Tempo de clone *bare* | Preparo `dry_run` | Ingestão recomendada |
|---|---:|---:|---:|---:|---|
| `expressjs/express` | 12 MB | 6.186 | ~16s | ~0,12s | `remote_https` |
| `gin-gonic/gin` | 11 MB | 2.024 | ~24s | ~0,06s | `remote_https` |
| `vuejs/core` | 53 MB | 7.347 | ~43s | ~0,18s | `bare_clone` *(excede timeout de 30s)* |
| `docker/compose` | 34 MB | 6.541 | ~52s | ~0,18s | `bare_clone` *(excede timeout de 30s)* |
| `django/django` | 280 MB | 35.165 | ~90s | ~0,73s | `bare_clone` *(excede timeout de 30s)* |

---

## 3. Resultados por Caso

| ID | Repositório | Tipo / Subtipo | Skill | Status | Tempo | Turnos | Retries | Tokens | `supported` | `insuff` | `gap` | Citações | Expectativa |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|:---:|
| `web-01` | `expressjs/express` | `positive` | `nodejs` | `completed` | 15,27s | 5 | 0 | 51.373 | 1 | 2 | 0 | 3 | Pass |
| `web-02` | `expressjs/express` | `positive` | `javascript` | `completed` | 53,85s | 11 | 3 | 168.165 | 16 | 2 | 0 | 31 | Pass |
| `web-03` | `expressjs/express` | `negative` / `css_only` | `nodejs` | `completed` | 7,07s | 3 | 0 | 19.728 | 0 | 0 | 0 | 0 | Pass |
| `web-04` | `expressjs/express` | `negative` / `docs_only` | `javascript` | `completed` | 4,26s | 3 | 0 | 23.458 | 0 | 0 | 0 | 0 | Pass |
| `web-05` | `expressjs/express` | `negative` / `config_only` | `nodejs` | `completed` | 6,45s | 3 | 0 | 21.036 | 0 | 0 | 1 | 2 | Pass |
| `web-06` | `gin-gonic/gin` | `positive` | `golang` | `completed` | 74,56s | 15 | 1 | 316.820 | 19 | 7 | 0 | 51 | Pass |
| `web-07` | `gin-gonic/gin` | `negative` / `docs_only` | `golang` | `completed` | 4,72s | 3 | 0 | 23.564 | 0 | 0 | 0 | 0 | Pass |
| `web-08` | `gin-gonic/gin` | `negative` / `ci_only` | `golang` | `completed` | 4,48s | 3 | 0 | 23.471 | 0 | 0 | 0 | 0 | Pass |
| `web-09` | `vuejs/core` | `positive` | `vue` | `completed` | 40,53s | 16 | 1 | 269.488 | 6 | 1 | 1 | 17 | Pass |
| `web-10` | `vuejs/core` | `positive` | `typescript` | `completed` | 86,34s | 13 | 5 | 290.707 | 13 | 1 | 1 | 22 | Pass |
| `web-11` | `vuejs/core` | `negative` / `docs_only` | `vue` | `completed` | 9,04s | 5 | 0 | 35.213 | 0 | 1 | 0 | 1 | Pass |
| `web-12` | `vuejs/core` | `negative` / `config_only` | `typescript` | `completed` | 4,30s | 3 | 0 | 19.134 | 0 | 0 | 0 | 0 | Pass |
| `web-13` | `docker/compose` | `positive` | `golang` | `completed` | 56,92s | 14 | 2 | 224.287 | 12 | 2 | 1 | 25 | Pass |
| `web-14` | `docker/compose` | `positive` | `docker` | `completed` | 46,14s | 9 | 2 | 125.025 | 12 | 2 | 1 | 22 | Pass |
| `web-15` | `docker/compose` | `negative` / `docs_only` | `golang` | `completed` | 8,05s | 3 | 0 | 29.202 | 0 | 0 | 1 | 3 | Pass |
| `web-16` | `docker/compose` | `negative` / `ci_only` | `golang` | `completed` | 6,14s | 3 | 0 | 25.365 | 0 | 0 | 0 | 0 | Pass |
| `web-17` | `django/django` | `positive` | `django` | `completed` | 32,71s | 12 | 1 | 167.095 | 8 | 0 | 0 | 17 | Pass |
| `web-18` | `django/django` | `positive` | `python` | `error_502` | 56,66s | — | — | — | — | — | — | — | Fail *(max_turns)* |
| `web-19` | `django/django` | `negative` / `css_only` | `django` | `completed` | 6,28s | 3 | 0 | 19.611 | 0 | 0 | 0 | 0 | Pass |
| `web-20` | `django/django` | `negative` / `css_only` | `python` | `completed` | 8,46s | 3 | 0 | 20.307 | 0 | 0 | 1 | 4 | Pass |
| `web-21` | `django/django` | `negative` / `docs_only` | `django` | `completed` | 7,77s | 4 | 0 | 27.163 | 0 | 0 | 0 | 0 | Pass |

---

## 4. Principais Achados

1. **Especificidade de 100% nos controles negativos (`12/12`, zero falsos positivos):**
   - Nenhum dos 12 contribuidores de `css_only`, `docs_only`, `config_only` ou `ci_only` recebeu qualquer skill `supported`, mesmo em repositórios icônicos das linguagens alvo (`express`, `gin`, `vue`, `docker/compose`, `django`).
   - O **cenário canônico do `AGENTS.md`** (`web-19` e `web-20`: autor que alterou apenas 3 arquivos `.css` do Django Admin em `django/django`) resultou em `0` skills `supported` tanto em `django` (`6,28s`) quanto em `python` (`8,46s`).
   - Controles negativos terminam muito rápido (**6,42s** e **3,25 turnos** em média; ~**23,9k tokens**).

2. **Autocorreção determinística crítica nos casos positivos:**
   - Em **7 dos 8** casos positivos concluídos houve entre `1` e `5` retries no `submit_assessments` (total de **15 autocorreções**), mantendo **100% das 198 citações finais verificadas contra `changed_lines` no Git**.
   - Destaque semântico: em `web-01` (`expressjs/express`, `nodejs`), o agente aprovou `nodejs.setimmediate` e classificou corretamente testes em Mocha/Supertest como `insufficient_evidence` para `nodejs.vitest`; em `web-17` (`django/django`), extraiu com precisão competências de ORM (`django.querying-data`, `django.filtering-lookups`, `django.create-update-delete`, `django.transactions`, `django.validation`).

3. **Dois pontos concretos de melhoria identificados:**
   - **Limite de turnos em catálogos densos + históricos ricos (`web-18`):** `django/django` + `python` estourou `max_turns = 16` (`error_502: Agent did not produce a verified assessment within the turn limit`), repetindo o padrão de `faltometro_ufrgs` + `flutter` (`exp-15`). Vale testar um orçamento de turnos mais folgado ou um lembrete de convergência mais cedo (ex.: no turno `max_turns - 3`) quando o catálogo é extenso.
   - **Calibração de `catalog_gap` vs. `[]` em controles negativos:** em `web-05` (bump de dependência em `package.json`), `web-15` (docs Markdown de Compose avaliado em `golang`) e `web-20` (CSS avaliado em `python`), o modelo emitiu `catalog_gap` em vez de abstenção vazia (`[]`). Embora não gere falso positivo (`supported = 0`), refinar a instrução para reservar `catalog_gap` apenas a trabalho técnico substantivo *dentro do escopo da skill alvo* deixará o sinal de lacunas de catálogo mais limpo.
