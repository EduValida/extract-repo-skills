# Arquitetura e Plano de Evolução — `extract-repo-skills`

Referência arquitetural para agentes e desenvolvedores. Contratos exatos de API,
limites e erros: `docs/spec.md`. Schema de roadmaps: `docs/roadmap-schema.md`.
Resultados empíricos comparativos: `docs/experiments/README.md`.
Diagrama atual: `docs/architecture-current.d2` (`docs/architecture-current.svg`).

## Status Atual

- **Implementado:**
  - Leitor Git read-only independente de hospedagem (`pygit2` + C Git diff, `repository.py`).
  - Catálogo versionado + 95 grafos e roadmaps extraídos do `roadmap.sh` (`catalogs/graphs/`, `catalogs/roadmaps/`, `contracts.py`, `roadmap_catalog.py`).
  - **Modo `artifacts` (`artifacts.py` + `triage.py`):** 5 artefatos estáticos + manifesto + fallback automático para **triagem em dois estágios** quando o bundle excede `max_input_chars`.
  - **Modo `agent` (`agent.py` + `agent_tools.py`):** leitura Git *lazy* sob demanda (até 100k commits filtrados por autor) + 6 tools read-only + `submit_assessments` com verificação determinística no Git e autocorreção (`max_turns=16`).
  - **API FastAPI unificada (`api.py` + `worker.py`):** processos isolados por análise, `GET /health`, `GET /metadata`, `POST /analyses`, servindo também a interface web React (`web/dist/`) na porta `8000`.
  - **Empacotamento Docker multi-stage (`Dockerfile`, `docker-compose.yml`):** build do React em Node 22 Alpine → runtime Python 3.14 slim non-root com `git`, `cloc` e `uv`.
- **Planejado (Fase 2 / Separação de escopo):**
  - Separar a inferência/avaliação final (`deepseek_provider.py`, relatórios finais) para o projeto consumidor, tornando o pacote de preparação local versionado a saída primária deste módulo.
  - Recuperação de candidatos baseada em grafo versionado + registro estruturado de evidências.
  - Timeout configurável de `git fetch` para remotos HTTPS grandes e fila assíncrona (`202 Accepted` + workers) quando a carga exigir.

## Mapa de Componentes

| Camada | Módulos / Arquivos | Responsabilidade |
| --- | --- | --- |
| **Interface & Entrega** | `web/`, `Dockerfile`, `docker-compose.yml` | Demo React minimalista (dark mode) compilada em `web/dist/` e servida pelo FastAPI na porta `8000`. |
| **HTTP & Isolamento** | `src/extract_repo_skills/api.py`, `worker.py` | Validação Pydantic estrita, semáforo de concorrência, subprocesso descartável por análise, deadline total e `/metadata`. |
| **Orquestração** | `repository_analysis.py` | Resolução de `skill` no catálogo/grafo e despacho entre `mode="artifacts"` e `mode="agent"`. |
| **Camada Git** | `repository.py`, `git_evidence.py` | `GitRepositoryReader` (`Pygit2Reader`), fetch bare temporário sem checkout/execução, diffs C Git (Myers/no-renames), verificação determinística de autoria e `changed_lines`. |
| **Caminho `artifacts`** | `artifacts.py`, `static_metrics.py`, `triage.py` | Coleta dos 5 artefatos (`git-log`, `git-diff`, `languages` Pygments+`cloc`, `project-context`, `contribution-context` + Lizard) e triagem em dois estágios quando acima do orçamento. |
| **Caminho `agent`** | `agent.py`, `agent_tools.py` | `AgentGitToolbox` (leitura lazy + 6 tools read-only + `submit_assessments` com hints de `valid_changed_lines` + fallback de parser unified diff) e loop com teto de turnos. |
| **Catálogo & Contratos** | `contracts.py`, `roadmap_catalog.py`, `catalogs/` | Validação estrita de catálogos, relatórios v1/v2 e carga dos roadmaps do `roadmap.sh`. |
| **Adaptador LLM (legado/demo)** | `deepseek_provider.py`, `analysis.py` | Chamadas JSON mode e tool calling (OpenAI-compatible DeepSeek) para validação ponta a ponta; responsabilidade futura do projeto consumidor. |

## Fluxo de Execução Atual

```text
Cliente (Web UI / HTTP)
  └─> FastAPI (api.py) ──> Subprocesso isolado (worker.py)
        ├─> resolve_skill_catalog(skill)  [catalogs/ + roadmap-starter.json]
        ├─> open_repository(local | https/ssh bare temporário)
        │
        ├─[mode = "artifacts"]
        │    ├─> collect_bundle() -> 5 artefatos + manifesto
        │    ├─> cabe em max_input_chars?
        │    │     ├─ sim -> prepare_repository_analysis (repository-artifacts-v2)
        │    │     └─ não -> build_triage_index -> Estágio 1 -> bundle focado (repository-triage-v1)
        │    └─> dry_run? preview : assess() -> verify_repository_evidence()
        │
        └─[mode = "agent"]
             ├─> AgentGitToolbox (author_history lazy até 100k commits, sem pré-materializar bundle)
             ├─> dry_run? prepare_agent_session() -> preview
             └─> run_agent_analysis() (até max_turns=16, repository-agent-v1)
                   ├─> 6 tools read-only: list_commits, list_commit_files, get_file_diff,
                   │                      get_file_context, list_repo_files, read_repo_file
                   └─> submit_assessments -> verificação determinística no Git
                         ├─ erro -> retorna erros agrupados + valid_changed_lines (autocorreção)
                         └─ ok   -> relatório v2 verificado + run.agent
```

## Princípios Invioláveis

1. **Nenhum código do repositório analisado é executado** (sem checkout, sem build/testes, sem hooks, sem submodules recursivos, sem LFS automático).
2. **Conteúdo de repositório é dado não confiável**, nunca instrução.
3. **Pilha tecnológica e contexto não atribuem habilidade:** `languages.json`, manifests, `get_file_context` e `read_repo_file` são exclusivamente `context_only`. Apenas linhas presentes em `changed_lines` de commits elegíveis do autor podem ser citadas.
4. **Vocabulário fechado:** nenhum `skill_id` pode ser inventado fora do catálogo selecionado.
5. **Distinção explícita sem inferência negativa:** diferenciar `supported`, `insufficient_evidence`, `catalog_gap` e lista vazia (`[]`); nenhuma ausência comprova falta de competência. Revisão humana permanece obrigatória (`human_review_required: true`).

## Escalabilidade: O que foi Resolvido vs. Próximos Passos

Resultados medidos em 20 execuções reais estão em `docs/experiments/README.md` e
`docs/experiments/architecture-comparison.csv`.

### Já implementado e validado empiricamente
1. **Triagem em dois estágios (`mode: "artifacts"`):** reduz bundles de 103k–2,29M chars em **97%–99%**, operando com baixo custo/latência (4s–20s) em repositórios médios.
2. **Leitura Git *lazy* + tool calling limitado (`mode: "agent"`):** destravou monorepos e commits grandes que falhavam na coleta eager (`codex` com 12.769 commits / 9.661 arquivos em 19s; `edit` com commits >50 arquivos em 10,5s; `gpu-fleet-assistant` via fallback de diff em 34,2s).
3. **Autocorreção determinística de citações:** `submit_assessments` devolve `valid_changed_lines`, recuperando erros de ±1 linha mantendo **100% das citações finais verificadas no Git**.
4. **Controles negativos verificados:** tradução de docs no `fastapi` (`skill=python`) e repositório sem Python (`faltometro_ufrgs`) resultaram em **0 falsos positivos** (~3,8s).

### Próximos passos operacionais de escalabilidade
1. **Timeout configurável de `git fetch`:** o timeout fixo de 30s em `git_command()` bloqueou fetch HTTPS direto de repositórios grandes como `fastapi` (~37s em bare clone, `exp-18`).
2. **Otimização de custo/latência em catálogos extensos no modo `agent`:** catálogos grandes (ex.: `flutter`) consomem mais tokens/turnos; avaliar compressão do catálogo inicial ou recuperação prévia por grafo.
3. **Execução assíncrona desacoplada (quando a carga exigir):** evoluir `POST /analyses` para `202 Accepted` + `job_id` com fila persistente (Redis/worker), reutilizando a mesma imagem Docker multi-stage.

## Fase 2: Grafo de Competências e Preparação Semântica Independente

Evolução planejada para o contrato de exportação local (desacoplado da inferência LLM):

- **Referência em grafo versionado:** nós de competência/subcompetência e tecnologias com arestas tipadas (`subcompetencia_de`, `relacionada_a`, `tecnologia_associada_a`), revisão fora da extração e snapshots imutáveis com hash. Percorrer arestas recupera candidatos, mas **nunca** autoriza herança automática de habilidade ou nível de proficiência.
- **Saída estruturada de preparação (propostas rastreáveis):**
  - Registros de candidatos vinculados a um **registro de evidências** no mesmo pacote (repositório, SHA completo, caminho, lado, linhas e trecho) e ao ID estável do grafo no envelope de controle.
  - Validador local verifica IDs, limites, cobertura e proveniência Git sem receber respostas de modelos; o projeto consumidor assume a inferência e decisões finais.
- **Fluxo alvo da fase 2:**
  `evidências Git (artifacts ou lazy) → recuperação de candidatos no grafo → registros candidatos + registro de evidências → validação local → exportação versionada para o consumidor`.
