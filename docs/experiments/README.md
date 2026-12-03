# Experimentos Comparativos — Triagem em Dois Estágios vs. Modo Agêntico

Este diretório consolida os resultados empíricos dos testes iniciais realizados com o modelo `deepseek-flash` (API DeepSeek) comparando duas evoluções de escalabilidade sobre o coletor estático original:

- **`two-stage-triage`** (branch `feat/two-stage-triage`): coleta estática completa + Estágio 1 sobre índice compacto + Estágio 2 apenas nos diffs selecionados (`max_input_chars = 100.000`, `max_context_chars = 25.000`, `max_commits = 50`).
- **`agent`** (branch `feat/agentic-tools`): leitura Git *lazy* (sob demanda, sem pré-materializar todos os artefatos) + 6 tools read-only + `submit_assessments` com verificação determinística no Git e feedback de autocorreção (`max_turns = 8` ou `16`, `max_commits = 50`).

## Dados estruturados

- Tabela comparativa inicial (20 execuções): [`architecture-comparison.csv`](./architecture-comparison.csv)
- Benchmark web mainstream (21 casos em 5 repositórios: `expressjs/express`, `gin-gonic/gin`, `vuejs/core`, `docker/compose`, `django/django`):
  - Casos curados com SHAs fixados: [`web-benchmark-cases.csv`](./web-benchmark-cases.csv)
  - Resultados completos das 21 execuções: [`web-benchmark-results.csv`](./web-benchmark-results.csv)
  - Relatório consolidado: [`web-benchmark-results.md`](./web-benchmark-results.md)

### Descrição das colunas principais

| Coluna | Significado |
|---|---|
| `source_type` | `local` (repositório local), `remote_https` (fetch direto via HTTPS público) ou `bare_clone` (clone bare prévio) |
| `case_type` | `positive`, `negative_control` (ex.: tradutor de docs ou linguagem ausente), `negative_or_partial`, `stress_large_commit`, `stress_monorepo` |
| `architecture` | `two-stage-triage` ou `agent` |
| `status` | `completed`, `error_413` (limite de coleta), `error_502` (rejeição na validação/turnos), `error_504` (timeout de `git fetch`), `error_collect` |
| `bundle_chars` / `index_chars` | Tamanho do bundle completo vs. índice compacto no modo `two-stage-triage` |
| `turns_used` / `tool_calls` / `validation_retries` | Métricas de execução do loop limitado no modo `agent` |
| `verified_citations` | Total de citações `(commit, path, side, start_line, end_line)` verificadas deterministicamente contra `changed_lines` no Git |

## Principais achados para o time

1. **Redução de payload no `two-stage-triage`:** o índice compacto reduziu bundles de 103k–2,29M caracteres em **97%–99%**, viabilizando repositórios reais em 4s–20s com baixo consumo de tokens (~10k–42k).
2. **Escala em monorepos e commits grandes no modo `agent`:** a leitura Git *lazy* destravou os 3 repositórios que falhavam antes na coleta (`codex` com 12.769 commits / 9.661 arquivos em 19s; `edit` com commits >50 arquivos em 10,5s; `gpu-fleet-assistant` com fallback de diff em 34,2s).
3. **Autocorreção determinística de citações:** o `submit_assessments` com retorno de `valid_changed_lines` recuperou automaticamente erros de ±1 linha em `codex`, `faltometro_ufrgs` (`aspnet-core` e `flutter`), `httpx` e `fastapi` — mantendo **100% das citações finais verificadas no Git**.
4. **Rigor contra atribuição por stack (controles negativos):**
   - `fastapi/fastapi` (`skill=python`): o dev core (`tiangolo@gmail.com`) obteve **22 skills `supported` / 49 evidências**, enquanto um contribuidor que apenas traduziu `docs/ko/.../custom-response.md` terminou em **3,76s com `0` skills atribuídas**.
   - `faltometro_ufrgs` (`skill=python`): **`0` skills atribuídas** em 3,82s.
5. **Trade-off de custo/latência e ponto operacional:** o modo `agent` tem maior cobertura e capacidade de investigação em repositórios grandes, mas consome mais tokens e tempo em catálogos extensos (ex.: `flutter` levou 95,8s / 444k tokens em 16 turnos). Para fetch HTTPS remoto de repositórios grandes como o `fastapi` (~37s de clone bare), o timeout padrão de `30s` do `git_command()` precisará ser configurável.
