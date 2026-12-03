// Static demo snapshots derived from documented experiment patterns
// (docs/experiments/architecture-comparison.csv) for offline / instant demos.
// Always surfaced in the UI with an explicit static-example banner.

export const FALLBACK_SKILLS = [
  { slug: "python", title: "Python", total_topics: 18, total_subtopics: 94, featured: true },
  { slug: "rust", title: "Rust", total_topics: 14, total_subtopics: 76, featured: true },
  { slug: "css", title: "CSS", total_topics: 12, total_subtopics: 62, featured: true },
  { slug: "typescript", title: "TypeScript", total_topics: 16, total_subtopics: 81, featured: true },
  { slug: "react", title: "React", total_topics: 15, total_subtopics: 88, featured: true },
  { slug: "flutter", title: "Flutter", total_topics: 14, total_subtopics: 92, featured: true },
  { slug: "aspnet-core", title: "ASP.NET Core", total_topics: 15, total_subtopics: 84, featured: true },
  { slug: "go", title: "Go", total_topics: 12, total_subtopics: 68, featured: true },
  { slug: "docker", title: "Docker", total_topics: 11, total_subtopics: 54, featured: true },
];

export const SAMPLE_RUNS = [
  {
    id: "positive-fastapi",
    label: "Positivo · FastAPI (Python)",
    description:
      "Contribuidor core com código Python verificado, autocorreção de citação no submit_assessments e 100% de evidências auditadas no Git.",
    elapsedMs: 18400,
    request: {
      repository: "local:fastapi",
      user: { emails: ["tiangolo@gmail.com"] },
      skill: "python",
      ref: "HEAD",
      max_commits: 50,
      dry_run: false,
      mode: "agent",
      max_turns: 16,
    },
    response: {
      status: "completed",
      report: {
        schema_version: 2,
        catalog: {
          id: "roadmap-python",
          version: "1.0.0",
          sha256: "8f3c1e7b9a4d2c6f1b8e0a5d3f7c9e2b4a6d8f0c1e3a5b7d9f2c4e6a8b0d1e2f",
        },
        repository: "local:fastapi",
        user: { emails: ["tiangolo@gmail.com"] },
        reference: {
          requested: "HEAD",
          resolved: "a4d9f12c8e7b3a109c5f2d8e4b6a1c3e5f7a9b0c",
        },
        selection: {
          max_commits: 50,
          reachable_commits: 4120,
          matching_commits: 50,
          omitted_by_commit_limit: 912,
          coverage_complete: false,
          selected: [
            {
              commit: "a4d9f12c8e7b3a109c5f2d8e4b6a1c3e5f7a9b0c",
              author_email: "tiangolo@gmail.com",
            },
            {
              commit: "7c2e8b4f1a9d6e305b8c2a4f7e1d9b3a5c7e9f1a",
              author_email: "tiangolo@gmail.com",
            },
            {
              commit: "3e9a5c1f8b4d2e706a1c9f3b5d7e2a4c6f8b0d2e",
              author_email: "tiangolo@gmail.com",
            },
          ],
          excluded: [
            {
              commit: "9b1d4f7a2c5e8a301d6f9b2c4e7a0d3f5b8c1e4a",
              reason: "merge_commit",
            },
          ],
        },
        assessments: [
          {
            decision: "supported",
            skill_id: "python.type-annotations",
            rationale:
              "Adiciona tipagem explícita com ParamSpec, TypeVar e Annotated em dependências assíncronas do roteador, alterando diretamente a assinatura de validação em tempo de execução.",
            evidence: [
              {
                commit: "a4d9f12c8e7b3a109c5f2d8e4b6a1c3e5f7a9b0c",
                path: "fastapi/dependencies/utils.py",
                side: "after",
                start_line: 142,
                end_line: 158,
              },
              {
                commit: "a4d9f12c8e7b3a109c5f2d8e4b6a1c3e5f7a9b0c",
                path: "fastapi/routing.py",
                side: "after",
                start_line: 288,
                end_line: 299,
              },
            ],
          },
          {
            decision: "supported",
            skill_id: "python.async-await",
            rationale:
              "Implementa resolução assíncrona de gerenciadores de contexto (AsyncExitStack) no ciclo de vida das dependências por requisição e trata cancelamento explícito.",
            evidence: [
              {
                commit: "7c2e8b4f1a9d6e305b8c2a4f7e1d9b3a5c7e9f1a",
                path: "fastapi/dependencies/utils.py",
                side: "after",
                start_line: 511,
                end_line: 534,
              },
            ],
          },
          {
            decision: "supported",
            skill_id: "python.testing-pytest",
            rationale:
              "Escreve testes parametrizados em pytest cobrindo validação de resposta e propagação de exceções em rotas assíncronas.",
            evidence: [
              {
                commit: "3e9a5c1f8b4d2e706a1c9f3b5d7e2a4c6f8b0d2e",
                path: "tests/test_dependency_contextmanager.py",
                side: "after",
                start_line: 24,
                end_line: 52,
              },
            ],
          },
          {
            decision: "catalog_gap",
            skill_id: null,
            rationale:
              "Implementa geração customizada de esquema OpenAPI 3.1 com discriminadores JSON Schema; trabalho técnico substantivo sem tópico equivalente direto no catálogo Python atual.",
            evidence: [
              {
                commit: "7c2e8b4f1a9d6e305b8c2a4f7e1d9b3a5c7e9f1a",
                path: "fastapi/openapi/utils.py",
                side: "after",
                start_line: 304,
                end_line: 326,
              },
            ],
          },
        ],
      },
      run: {
        provider: "deepseek",
        requested_model: "deepseek-flash",
        returned_model: "deepseek-flash",
        prompt_version: "repository-agent-v1",
        git_evidence_verified: true,
        human_review_required: true,
        usage: {
          prompt_tokens: 34210,
          completion_tokens: 2840,
          total_tokens: 37050,
        },
        agent: {
          used: true,
          turns: 5,
          max_turns: 16,
          tool_calls_count: 8,
          validation_retries: 1,
          verified_citations: 5,
          tool_calls: [
            {
              turn: 1,
              tool: "list_commit_files",
              arguments: {
                commit: "a4d9f12c8e7b3a109c5f2d8e4b6a1c3e5f7a9b0c",
                path_prefix: "fastapi/",
              },
              ok: true,
            },
            {
              turn: 1,
              tool: "list_commit_files",
              arguments: {
                commit: "7c2e8b4f1a9d6e305b8c2a4f7e1d9b3a5c7e9f1a",
                path_prefix: "fastapi/",
              },
              ok: true,
            },
            {
              turn: 2,
              tool: "get_file_diff",
              arguments: {
                commit: "a4d9f12c8e7b3a109c5f2d8e4b6a1c3e5f7a9b0c",
                path: "fastapi/dependencies/utils.py",
              },
              ok: true,
            },
            {
              turn: 2,
              tool: "get_file_diff",
              arguments: {
                commit: "a4d9f12c8e7b3a109c5f2d8e4b6a1c3e5f7a9b0c",
                path: "fastapi/routing.py",
              },
              ok: true,
            },
            {
              turn: 3,
              tool: "get_file_diff",
              arguments: {
                commit: "7c2e8b4f1a9d6e305b8c2a4f7e1d9b3a5c7e9f1a",
                path: "fastapi/dependencies/utils.py",
              },
              ok: true,
            },
            {
              turn: 3,
              tool: "get_file_diff",
              arguments: {
                commit: "3e9a5c1f8b4d2e706a1c9f3b5d7e2a4c6f8b0d2e",
                path: "tests/test_dependency_contextmanager.py",
              },
              ok: true,
            },
            {
              turn: 4,
              tool: "submit_assessments",
              arguments: { assessments_count: 4 },
              ok: false,
            },
            {
              turn: 5,
              tool: "submit_assessments",
              arguments: { assessments_count: 4 },
              ok: true,
            },
          ],
        },
      },
    },
  },
  {
    id: "negative-control-docs",
    label: "Controle Negativo · Docs em Repo Python",
    description:
      "Contribuidor que alterou apenas tradução Markdown em um repositório Python: o agente abstém com 0 falsos positivos em 3 turnos.",
    elapsedMs: 3760,
    request: {
      repository: "local:fastapi",
      user: { emails: ["koogmlcks@gmail.com"] },
      skill: "python",
      ref: "HEAD",
      max_commits: 50,
      dry_run: false,
      mode: "agent",
      max_turns: 16,
    },
    response: {
      status: "completed",
      report: {
        schema_version: 2,
        catalog: {
          id: "roadmap-python",
          version: "1.0.0",
          sha256: "8f3c1e7b9a4d2c6f1b8e0a5d3f7c9e2b4a6d8f0c1e3a5b7d9f2c4e6a8b0d1e2f",
        },
        repository: "local:fastapi",
        user: { emails: ["koogmlcks@gmail.com"] },
        reference: {
          requested: "HEAD",
          resolved: "a4d9f12c8e7b3a109c5f2d8e4b6a1c3e5f7a9b0c",
        },
        selection: {
          max_commits: 50,
          reachable_commits: 4120,
          matching_commits: 1,
          omitted_by_commit_limit: 0,
          coverage_complete: true,
          selected: [
            {
              commit: "5d8b2a9f4c1e7b309d2a6c8e1f4b7a2c5d8e0f1b",
              author_email: "koogmlcks@gmail.com",
            },
          ],
          excluded: [],
        },
        assessments: [],
      },
      run: {
        provider: "deepseek",
        requested_model: "deepseek-flash",
        returned_model: "deepseek-flash",
        prompt_version: "repository-agent-v1",
        git_evidence_verified: true,
        human_review_required: true,
        usage: {
          prompt_tokens: 17910,
          completion_tokens: 757,
          total_tokens: 18667,
        },
        agent: {
          used: true,
          turns: 3,
          max_turns: 16,
          tool_calls_count: 3,
          validation_retries: 0,
          verified_citations: 0,
          tool_calls: [
            {
              turn: 1,
              tool: "list_commit_files",
              arguments: {
                commit: "5d8b2a9f4c1e7b309d2a6c8e1f4b7a2c5d8e0f1b",
              },
              ok: true,
            },
            {
              turn: 2,
              tool: "get_file_diff",
              arguments: {
                commit: "5d8b2a9f4c1e7b309d2a6c8e1f4b7a2c5d8e0f1b",
                path: "docs/ko/docs/advanced/custom-response.md",
              },
              ok: true,
            },
            {
              turn: 3,
              tool: "submit_assessments",
              arguments: { assessments_count: 0 },
              ok: true,
            },
          ],
        },
      },
    },
  },
  {
    id: "monorepo-rust",
    label: "Monorepo · Codex (Rust)",
    description:
      "Leitura Git lazy em monorepo de 12.769 commits com 2 autocorreções determinísticas de intervalo de linhas.",
    elapsedMs: 19010,
    request: {
      repository: "local:codex",
      user: { emails: ["jif@openai.com"] },
      skill: "rust",
      ref: "HEAD",
      max_commits: 50,
      dry_run: false,
      mode: "agent",
      max_turns: 16,
    },
    response: {
      status: "completed",
      report: {
        schema_version: 2,
        catalog: {
          id: "roadmap-starter",
          version: "0.2.0",
          sha256: "2b4d6f8a0c2e4a6c8e0b2d4f6a8c0e2b4d6f8a0c2e4a6c8e0b2d4f6a8c0e2b4d",
        },
        repository: "local:codex",
        user: { emails: ["jif@openai.com"] },
        reference: {
          requested: "HEAD",
          resolved: "c1f3e5a7b9d1f3a5c7e9b1d3f5a7c9e1b3d5f7a9",
        },
        selection: {
          max_commits: 50,
          reachable_commits: 12769,
          matching_commits: 50,
          omitted_by_commit_limit: 214,
          coverage_complete: false,
          selected: [
            {
              commit: "c1f3e5a7b9d1f3a5c7e9b1d3f5a7c9e1b3d5f7a9",
              author_email: "jif@openai.com",
            },
            {
              commit: "8e2a4c6f0b2d4e6a8c0f2b4d6e8a0c2f4b6d8e0a",
              author_email: "jif@openai.com",
            },
          ],
          excluded: [],
        },
        assessments: [
          {
            decision: "supported",
            skill_id: "rust.programming",
            rationale:
              "Implementa tratamento estruturado de resultados e propagação de erros com enums, pattern matching e traits em módulos Rust do runtime de execução, acompanhado de testes unitários.",
            evidence: [
              {
                commit: "c1f3e5a7b9d1f3a5c7e9b1d3f5a7c9e1b3d5f7a9",
                path: "codex-rs/core/src/exec.rs",
                side: "after",
                start_line: 88,
                end_line: 114,
              },
              {
                commit: "8e2a4c6f0b2d4e6a8c0f2b4d6e8a0c2f4b6d8e0a",
                path: "codex-rs/core/src/sandbox.rs",
                side: "after",
                start_line: 201,
                end_line: 229,
              },
            ],
          },
        ],
      },
      run: {
        provider: "deepseek",
        requested_model: "deepseek-flash",
        returned_model: "deepseek-flash",
        prompt_version: "repository-agent-v1",
        git_evidence_verified: true,
        human_review_required: true,
        usage: {
          prompt_tokens: 44120,
          completion_tokens: 3789,
          total_tokens: 47909,
        },
        agent: {
          used: true,
          turns: 6,
          max_turns: 16,
          tool_calls_count: 7,
          validation_retries: 2,
          verified_citations: 2,
          tool_calls: [
            {
              turn: 1,
              tool: "list_commit_files",
              arguments: {
                commit: "c1f3e5a7b9d1f3a5c7e9b1d3f5a7c9e1b3d5f7a9",
                path_prefix: "codex-rs/",
              },
              ok: true,
            },
            {
              turn: 2,
              tool: "get_file_diff",
              arguments: {
                commit: "c1f3e5a7b9d1f3a5c7e9b1d3f5a7c9e1b3d5f7a9",
                path: "codex-rs/core/src/exec.rs",
              },
              ok: true,
            },
            {
              turn: 2,
              tool: "list_commit_files",
              arguments: {
                commit: "8e2a4c6f0b2d4e6a8c0f2b4d6e8a0c2f4b6d8e0a",
                path_prefix: "codex-rs/",
              },
              ok: true,
            },
            {
              turn: 3,
              tool: "get_file_diff",
              arguments: {
                commit: "8e2a4c6f0b2d4e6a8c0f2b4d6e8a0c2f4b6d8e0a",
                path: "codex-rs/core/src/sandbox.rs",
              },
              ok: true,
            },
            {
              turn: 4,
              tool: "submit_assessments",
              arguments: { assessments_count: 1 },
              ok: false,
            },
            {
              turn: 5,
              tool: "submit_assessments",
              arguments: { assessments_count: 1 },
              ok: false,
            },
            {
              turn: 6,
              tool: "submit_assessments",
              arguments: { assessments_count: 1 },
              ok: true,
            },
          ],
        },
      },
    },
  },
];
