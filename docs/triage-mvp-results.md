# Resultados Práticos — MVP de Triagem em Dois Estágios

Compilação de testes executados na branch `feat/two-stage-triage` com o modelo `deepseek-flash` (API DeepSeek, JSON mode) e orçamento `max_input_chars = 100.000`, `max_context_chars = 25.000`, `max_commits = 50`.

## Arquitetura testada

1. **Coleta estática local** (`pygit2` + C Git + Pygments + `cloc` + Lizard), omitindo explicitamente snippets individuais que excedem `max_context_chars` (`omitted_reason: "context_limit"`) sem descartar o commit inteiro.
2. **Estágio 1 — Triagem (quando o bundle excede 100k chars):** gera um índice compacto (SHAs, mensagens resumidas, caminhos, linhas `+/-`, funções alteradas e resumo de linguagens) e pede ao modelo os `(commit, path)` mais relevantes para a `skill` alvo.
3. **Estágio 2 — Avaliação focada:** envia apenas os diffs/contextos dos itens escolhidos dentro do orçamento e valida **100% das citações de linha** diretamente contra os objetos Git.

---

## Resumo dos testes em repositórios reais

| Repositório | Skill alvo | Commits analisados | Bundle completo | Índice (Est. 1) | Redução | Tempo total | Tokens (Est. 1 + Est. 2) | Resultado |
|---|---|---:|---:|---:|---:|---:|---:|---|
| `matricula-ai` | `python` | 20 | 2.290.854 chars | 27.593 chars | **-98,8%** | 19,85s | 12,3k + 30,1k | **30 competências `supported`** (100% verificadas no Git) |
| `daydream-rs` | `rust` | 10 | 340.282 chars | 7.023 chars | **-98,0%** | 6,64s | 3,7k + 23,2k | **`supported: rust.programming`** (5 evidências verificadas) |
| `simple-website` | `css` | 10 | 147.991 chars | 3.931 chars | **-97,3%** | 7,79s | 2,6k + 30,1k | 3× `insufficient_evidence` + 1× `catalog_gap` |
| `spotify-extract` | `python` | 1 | 103.040 chars | 1.864 chars | **-98,2%** | 10,39s | 3,7k + 24,5k | **15 competências `supported`** (pulou `uv.lock`, focou em `main.py`/`test_main.py`) |
| `faltometro_ufrgs` | `python` *(controle)* | 49 | 1.076.322 chars | 26.531 chars | **-97,5%** | 3,82s | 10,6k + 0 | **0 avaliações** — triagem detectou ausência de Python e pulou Estágio 2 |
| `faltometro_ufrgs` | `flutter` | 49 | 1.076.322 chars | 26.531 chars | **-97,5%** | 9,01s | 12,5k + 21,0k | 3× `insufficient_evidence` *(ver detalhes abaixo)* |
| `faltometro_ufrgs` | `aspnet-core` | 49 | 1.076.322 chars | 26.531 chars | **-97,5%** | 10,15s | — | **Rejeitado (`502`)** pelo validador Git: modelo citou linha não alterada |

### Teste de estresse em repositórios maiores (gargalos na coleta estática)

| Repositório | Escala do repo | Skill alvo | Comportamento observado |
|---|---|---|---|
| `edit` (Microsoft Edit) | 446 commits, 153 arquivos | `rust` | Falhou na coleta (`5,85s`) com `413 changed_files_limit` (1 commit tocou >50 arquivos). |
| `codex` (OpenAI Codex) | 12.769 commits, 9.661 arquivos | `rust` | Falhou na coleta (`0,52s`) com `413 history_limit` (estourou o teto de 5MB de mensagens ao ler todos os autores). |

---

## Destaque: `faltometro_ufrgs` (ferramenta dos alunos da UFRGS)

- **Stack do repositório:** Flutter (18 arquivos `.dart`) + backend C#/ASP.NET Core (13 arquivos `.cs` + `.sln`), 243 commits totais (49 selecionados no recorte `max_commits = 50`).
- **Bundle bruto:** `1.076.322` caracteres (antes inviável com erro `413 input_limit`). Com a triagem, o índice caiu para `26.531` caracteres (**-97,5%**).

Os três testes no `faltometro_ufrgs` ilustraram bem o comportamento do sistema:

1. **Controle negativo (`skill=python` — 3,82s):** a triagem reconheceu que não havia contribuições em Python no índice, devolveu lista vazia e evitou o custo do Estágio 2 sem gerar falsos positivos.
2. **Alvo `flutter` (9,01s):** a triagem listou primeiro arquivos de manifesto/build (`app/pubspec.yaml`, `build.gradle`, `gradle-wrapper.properties`) e, como o catálogo `flutter` é extenso, o corte de orçamento descartou os 11 itens seguintes (onde estavam os `.dart`). Ainda assim, o Estágio 2 respeitou corretamente o critério de evidência: marcou `flutter.flutter-cli`, `flutter.flutter-pub-dart-pub` e `flutter.pub-dev` como **`insufficient_evidence`**, recusando atribuir skill apenas por edição de `pubspec.yaml`.
   - *Ação identificada:* ajustar o prompt da triagem para priorizar arquivos de código-fonte antes de arquivos de configuração/build.
3. **Alvo `aspnet-core` (10,15s):** o modelo produziu uma citação apontando para linha fora do diff; o **validador determinístico no Git bloqueou o relatório (`502 assessment_rejected`)**, comprovando que a camada de verificação impede alucinações de evidência.

---

## Principais aprendizados e próximos passos

- **O que o MVP provou:** a triagem em dois estágios resolve o gargalo de contexto para repositórios de até ~2,3M chars com latência baixa (**4s–20s**), **0 arquivos inventados na triagem** (`ignored_invalid = 0` em todas as execuções) e verificação estrita no Git.
- **Refino imediato no Estágio 1:** instruir a triagem a priorizar código-fonte sobre manifests/build (evitando o caso do `faltometro_ufrgs` com `flutter`).
- **Próxima evolução para monorepos (`codex`, `edit`):** migrar a camada Git de coleta *eager* para leitura *lazy* (filtrando por autor direto no walk do `pygit2` e tratando `changed_files_limit` por commit) e expô-la via **tool calling read-only com teto fixo de turnos**, usando este pipeline de 2 estágios como baseline de custo, latência e qualidade.


## Ferramentas similares:

1. Produtos comerciais / plataformas de perfil dev

  • CodersRank / Sourcerer: conectam no GitHub/GitLab, analisam histórico de commits e linguagens e montam um perfil/score de tecnologias.
  • ViewSkill / GitRoll / GitScore / DevLevel: escaneiam repositórios públicos para gerar notas (ex.: Familiar a Expert) e substituir o currículo tradicional por
  "habilidades verificadas em código".
  • GitClear: focado em times de engenharia (Engineering Intelligence), usa métricas como Diff Delta e code churn para medir impacto e qualidade — não mapeia competências
  pedagógicas/de catálogo.

  2. Utilitários open-source com LLM

  • git2llm: CLI em Python voltada justamente para limpar ruído de repositórios Git (lockfiles, merges, commits de bot) antes de mandar histórico para LLMs.
  • GitAI: framework para extrair resumos e dados semânticos de múltiplos repositórios Git usando LLMs.

  3. Pesquisa acadêmica (MSR - Mining Software Repositories)

  • Disko (Liang et al.): framework acadêmico para detectar skills em software livre a partir de sinais observáveis de atividade no GitHub.
  • Git2KG: transforma histórico Git em grafos de conhecimento temporais para mapear foco técnico de desenvolvedores.
  • Trabalhos na SBC / Empirical Software Engineering: várias linhas de pesquisa sobre "library experts" (identificar domínio de bibliotecas/APIs via AST/diffs) e Source
  Signal Miners (SSM) para classificar áreas técnicas a partir de commits.
