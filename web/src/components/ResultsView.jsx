import { useMemo, useState } from "react";

const DECISION_LABELS = {
  supported: "Suportada",
  insufficient_evidence: "Evidência Insuficiente",
  catalog_gap: "Lacuna no Catálogo",
};

const STATUS_LABELS = {
  completed: "CONCLUÍDO",
  preview: "DRY RUN / PRÉVIA",
  no_eligible_contributions: "SEM CONTRIBUIÇÕES",
};

function shortSha(sha) {
  if (!sha || typeof sha !== "string") return "-";
  return sha.slice(0, 8);
}

function formatNumber(n) {
  if (typeof n !== "number" || Number.isNaN(n)) return "-";
  return n.toLocaleString("pt-BR");
}

function formatDuration(ms) {
  if (typeof ms !== "number" || Number.isNaN(ms)) return "-";
  return `${(ms / 1000).toFixed(2)}s`;
}

function formatArgs(args) {
  if (!args || typeof args !== "object") return "{}";
  const entries = Object.entries(args);
  if (entries.length === 0) return "{}";
  return entries
    .map(([k, v]) => {
      const val =
        k === "commit" && typeof v === "string" && v.length >= 12
          ? `${v.slice(0, 8)}…`
          : JSON.stringify(v);
      return `${k}=${val}`;
    })
    .join("  ");
}

export default function ResultsView({ result, requestMeta, elapsedMs, isSample }) {
  const isPreview = result?.status === "preview";
  const [activeTab, setActiveTab] = useState(isPreview ? "scope" : "assessments");
  const [decisionFilter, setDecisionFilter] = useState("all");
  const [copiedKey, setCopiedKey] = useState("");

  const report = result?.report || null;
  const run = result?.run || null;
  const prepared = result?.prepared || null;
  const bundle = result?.bundle || null;

  const assessments = report?.assessments || [];
  const toolCalls = run?.agent?.tool_calls || [];

  const counts = useMemo(() => {
    const out = { supported: 0, insufficient_evidence: 0, catalog_gap: 0 };
    for (const item of assessments) {
      if (item.decision in out) out[item.decision] += 1;
    }
    return out;
  }, [assessments]);

  const filteredAssessments = useMemo(() => {
    if (decisionFilter === "all") return assessments;
    return assessments.filter((item) => item.decision === decisionFilter);
  }, [assessments, decisionFilter]);

  const turnsGrouped = useMemo(() => {
    const map = new Map();
    for (const call of toolCalls) {
      const turn = call.turn ?? 0;
      if (!map.has(turn)) map.set(turn, []);
      map.get(turn).push(call);
    }
    return Array.from(map.entries()).sort((a, b) => a[0] - b[0]);
  }, [toolCalls]);

  const rawJson = useMemo(() => JSON.stringify(result, null, 2), [result]);

  const handleCopy = async (text, key) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(""), 1600);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const handleDownloadJson = () => {
    const blob = new Blob([rawJson], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const skillSlug = requestMeta?.skill || "analysis";
    link.href = url;
    link.download = `analysis-${skillSlug}-${result?.status || "result"}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  // Extract context/selection from either report, prepared.report_context, or bundle.manifest
  const reportCtx =
    report || prepared?.report_context || bundle?.manifest || null;
  const selection = reportCtx?.selection || null;
  const reference = reportCtx?.reference || null;
  const catalog = reportCtx?.catalog || run?.catalog || null;

  const totalCitations =
    run?.agent?.verified_citations ??
    assessments.reduce((acc, a) => acc + (a.evidence?.length || 0), 0);

  return (
    <section aria-label="Resultados da análise">
      {isSample && (
        <div className="notice-strip info">
          <span>
            <strong>EXEMPLO ESTÁTICO CARREGADO</strong> — Demonstração instantânea baseada
            nos experimentos documentados em <code>docs/experiments/</code>. Execute via
            botão acima para rodar ao vivo na API.
          </span>
          <span className="badge blue">MODO DEMO</span>
        </div>
      )}

      {/* Top KPI Strip */}
      <div className="kpi-grid">
        <div className="kpi-card">
          <span className="kpi-label">Status da Execução</span>
          <span className="kpi-value accent">
            {STATUS_LABELS[result.status] || result.status}
          </span>
          <span className="kpi-sub">
            {requestMeta?.skill ? `skill: ${requestMeta.skill}` : "—"}{" "}
            {elapsedMs != null ? `· ${formatDuration(elapsedMs)}` : ""}
          </span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">Skills Suportadas</span>
          <span className="kpi-value supported">
            {isPreview ? "—" : counts.supported}
          </span>
          <span className="kpi-sub">
            {isPreview
              ? "Dry run (sem chamada LLM)"
              : `${counts.insufficient_evidence} insuf. · ${counts.catalog_gap} lacuna`}
          </span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">Citações Auditadas</span>
          <span className="kpi-value">
            {isPreview ? "—" : formatNumber(totalCitations)}
          </span>
          <span className="kpi-sub">
            {run?.git_evidence_verified
              ? `100% verificadas no Git${
                  run?.agent?.validation_retries
                    ? ` · ${run.agent.validation_retries} autocorreção(ões)`
                    : ""
                }`
              : prepared?.commits
                ? `${prepared.commits.length} commit(s) no escopo`
                : "Sem verificação executada"}
          </span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">Loop Agêntico</span>
          <span className="kpi-value">
            {run?.agent?.used
              ? `${run.agent.turns}/${run.agent.max_turns || 16}`
              : prepared?.mode === "agent"
                ? `0/${prepared.max_turns || 16}`
                : "Estático"}
          </span>
          <span className="kpi-sub">
            {run?.agent?.used
              ? `${run.agent.tool_calls_count} tool calls · ${formatNumber(
                  run?.usage?.total_tokens
                )} tokens`
              : prepared?.tools
                ? `${prepared.tools.length} tools Git read-only prontas`
                : run?.triage?.used
                  ? "Triagem em dois estágios"
                  : "Pacote de 5 artefatos"}
          </span>
        </div>
      </div>

      {/* Tabs */}
      <div className="tabs-bar" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "assessments"}
          className={`tab-btn ${activeTab === "assessments" ? "active" : ""}`}
          onClick={() => setActiveTab("assessments")}
        >
          Avaliações e Evidências
          <span className="tab-count">{assessments.length}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "trace"}
          className={`tab-btn ${activeTab === "trace" ? "active" : ""}`}
          onClick={() => setActiveTab("trace")}
        >
          Trilha do Agente
          <span className="tab-count">{toolCalls.length}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "scope"}
          className={`tab-btn ${activeTab === "scope" ? "active" : ""}`}
          onClick={() => setActiveTab("scope")}
        >
          Escopo e Prévia
          <span className="tab-count">
            {selection?.selected?.length ?? prepared?.commits?.length ?? 0}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "json"}
          className={`tab-btn ${activeTab === "json" ? "active" : ""}`}
          onClick={() => setActiveTab("json")}
        >
          JSON Bruto
        </button>
      </div>

      {/* Tab Body */}
      <div className="results-body">
        {activeTab === "assessments" && (
          <div>
            {isPreview ? (
              <div className="empty-box">
                <h3 className="empty-box-title">
                  Execução em Modo Dry Run (Prévia Local)
                </h3>
                <p className="empty-box-desc">
                  Nenhuma chamada a LLM foi realizada e nenhuma avaliação final foi gerada.
                  A aba <strong>Escopo e Prévia</strong> exibe a seleção de commits,
                  identidade do catálogo e as ferramentas preparadas para o agente.
                </p>
              </div>
            ) : assessments.length === 0 ? (
              <div className="empty-box">
                <h3 className="empty-box-title">
                  {result.status === "no_eligible_contributions"
                    ? "Nenhuma contribuição elegível encontrada no recorte"
                    : "Nenhuma competência atribuída para esta skill no recorte"}
                </h3>
                <p className="empty-box-desc">
                  Uma lista vazia de avaliações registra ausência de evidência suficiente no
                  recorte analisado (por exemplo, alterações apenas em documentação ou fora
                  da skill alvo).{" "}
                  <strong>
                    Isso não comprova que o contribuidor não possua a habilidade.
                  </strong>
                </p>
              </div>
            ) : (
              <>
                <div className="filter-row">
                  <div className="filter-group">
                    {[
                      { id: "all", label: `Todas (${assessments.length})` },
                      { id: "supported", label: `Suportadas (${counts.supported})` },
                      {
                        id: "insufficient_evidence",
                        label: `Evidência Insuficiente (${counts.insufficient_evidence})`,
                      },
                      {
                        id: "catalog_gap",
                        label: `Lacuna no Catálogo (${counts.catalog_gap})`,
                      },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`chip-btn ${decisionFilter === opt.id ? "active" : ""}`}
                        onClick={() => setDecisionFilter(opt.id)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <span className="panel-hint">
                    Catálogo: {catalog?.id || "-"} v{catalog?.version || "-"}
                  </span>
                </div>

                <div className="assessment-list">
                  {filteredAssessments.map((item, idx) => (
                    <article
                      key={`${item.skill_id || "gap"}-${idx}`}
                      className="assessment-card"
                    >
                      <div className="assessment-card-header">
                        <span className="assessment-skill-id">
                          {item.skill_id || "null (catalog_gap)"}
                        </span>
                        <span className={`badge ${item.decision}`}>
                          {DECISION_LABELS[item.decision] || item.decision}
                        </span>
                      </div>

                      <div className="assessment-body">
                        <p className="assessment-rationale">{item.rationale}</p>

                        <div className="evidence-heading">
                          Evidências Git Verificadas ({item.evidence?.length || 0})
                        </div>
                        <div className="evidence-list">
                          {(item.evidence || []).map((ev, evIdx) => {
                            const copyId = `${idx}-${evIdx}`;
                            return (
                              <div key={copyId} className="evidence-row">
                                <div className="evidence-left">
                                  <button
                                    type="button"
                                    className="sha-btn"
                                    title={`Copiar SHA completo: ${ev.commit}`}
                                    onClick={() => handleCopy(ev.commit, copyId)}
                                  >
                                    {copiedKey === copyId
                                      ? "copiado"
                                      : shortSha(ev.commit)}
                                  </button>
                                  <span className="evidence-path">{ev.path}</span>
                                  <span className="evidence-lines">
                                    L{ev.start_line}–L{ev.end_line}
                                  </span>
                                </div>
                                <span className="evidence-side">side: {ev.side}</span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {activeTab === "trace" && (
          <div>
            {turnsGrouped.length === 0 ? (
              <div className="empty-box">
                <h3 className="empty-box-title">Nenhuma chamada de ferramenta registrada</h3>
                <p className="empty-box-desc">
                  {isPreview
                    ? "No modo Dry Run o loop agêntico não é executado. As 7 ferramentas read-only configuradas para o agente podem ser inspecionadas em Escopo e Prévia."
                    : "Esta execução não utilizou chamadas de tool calling do modo agêntico."}
                </p>
              </div>
            ) : (
              <div>
                <div className="panel-header">
                  <span className="panel-title">
                    Auditoria de Execução ({run?.agent?.turns} turnos ·{" "}
                    {run?.agent?.tool_calls_count} chamadas)
                  </span>
                  <span className="panel-hint">
                    Modelo: {run?.returned_model || run?.requested_model || "-"} · Retries
                    de validação: {run?.agent?.validation_retries ?? 0}
                  </span>
                </div>

                {turnsGrouped.map(([turnNum, calls]) => (
                  <div key={turnNum} className="turn-group">
                    <div className="turn-header">
                      <span>TURNO {String(turnNum).padStart(2, "0")}</span>
                      <span className="panel-hint">
                        {calls.length} chamada(s)
                      </span>
                    </div>
                    {calls.map((call, i) => (
                      <div key={`${turnNum}-${i}`} className="tool-call-row">
                        <span
                          className={`tool-name ${
                            call.tool.startsWith("submit_assessments") ? "submit" : ""
                          }`}
                        >
                          {call.tool}
                        </span>
                        <span className="tool-args">{formatArgs(call.arguments)}</span>
                        <span
                          className={`badge ${call.ok ? "supported" : "insufficient_evidence"}`}
                        >
                          {call.ok
                            ? "OK"
                            : call.tool.startsWith("submit_assessments")
                              ? "RETRY"
                              : "ERRO"}
                        </span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === "scope" && (
          <div>
            <div className="meta-grid">
              <div className="meta-box">
                <div className="meta-box-title">Repositório e Referência</div>
                <table className="kv-table">
                  <tbody>
                    <tr>
                      <th>repository</th>
                      <td>{reportCtx?.repository || requestMeta?.repository || "-"}</td>
                    </tr>
                    <tr>
                      <th>emails</th>
                      <td>
                        {(reportCtx?.user?.emails || requestMeta?.user?.emails || []).join(
                          ", "
                        ) || "-"}
                      </td>
                    </tr>
                    <tr>
                      <th>ref solicitada</th>
                      <td>{reference?.requested || requestMeta?.ref || "HEAD"}</td>
                    </tr>
                    <tr>
                      <th>SHA resolvido</th>
                      <td>{reference?.resolved || "-"}</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="meta-box">
                <div className="meta-box-title">Catálogo e Cobertura</div>
                <table className="kv-table">
                  <tbody>
                    <tr>
                      <th>catalog</th>
                      <td>
                        {catalog ? `${catalog.id} @ ${catalog.version}` : "-"}
                      </td>
                    </tr>
                    <tr>
                      <th>catalog sha256</th>
                      <td>{catalog?.sha256 ? `${catalog.sha256.slice(0, 24)}…` : "-"}</td>
                    </tr>
                    <tr>
                      <th>commits selecionados</th>
                      <td>
                        {selection
                          ? `${selection.selected?.length ?? 0} elegível(is) / ${
                              selection.excluded?.length ?? 0
                            } excluído(s)`
                          : prepared?.commits
                            ? `${prepared.commits.length} commit(s)`
                            : "-"}
                      </td>
                    </tr>
                    <tr>
                      <th>cobertura completa</th>
                      <td>
                        {selection
                          ? selection.coverage_complete
                            ? "sim"
                            : `não (${selection.omitted_by_commit_limit ?? 0} omitidos pelo teto)`
                          : "-"}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            {/* Agent tools preview on dry_run */}
            {prepared?.tools && prepared.tools.length > 0 && (
              <div style={{ marginBottom: 20 }}>
                <div className="panel-header">
                  <span className="panel-title">
                    Ferramentas Read-Only Disponíveis ao Agente ({prepared.tools.length})
                  </span>
                  <span className="panel-hint">
                    prompt: {prepared.prompt_version} · max_turns: {prepared.max_turns}
                  </span>
                </div>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th style={{ width: 210 }}>Tool</th>
                      <th>Descrição</th>
                    </tr>
                  </thead>
                  <tbody>
                    {prepared.tools.map((t) => (
                      <tr key={t.function.name}>
                        <td style={{ color: "var(--zed-blue-text)", fontWeight: 600 }}>
                          {t.function.name}
                        </td>
                        <td style={{ fontFamily: "var(--font-sans)" }}>
                          {t.function.description}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Selected commits list */}
            {selection?.selected && selection.selected.length > 0 && (
              <div style={{ marginBottom: 20 }}>
                <div className="panel-header">
                  <span className="panel-title">
                    Commits Elegíveis ({selection.selected.length})
                  </span>
                </div>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th style={{ width: 120 }}>SHA</th>
                      <th>Autor Gravado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selection.selected.slice(0, 25).map((item) => (
                      <tr key={item.commit}>
                        <td>{shortSha(item.commit)}</td>
                        <td>{item.author_email}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Excluded commits list */}
            {selection?.excluded && selection.excluded.length > 0 && (
              <div>
                <div className="panel-header">
                  <span className="panel-title">
                    Commits Excluídos ({selection.excluded.length})
                  </span>
                </div>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th style={{ width: 120 }}>SHA</th>
                      <th>Motivo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selection.excluded.slice(0, 20).map((item) => (
                      <tr key={item.commit}>
                        <td>{shortSha(item.commit)}</td>
                        <td>{item.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {activeTab === "json" && (
          <div className="code-frame">
            <div className="code-toolbar">
              <span>response.json · {(rawJson.length / 1024).toFixed(1)} KB</span>
              <div className="actions-group">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleCopy(rawJson, "raw-json")}
                >
                  {copiedKey === "raw-json" ? "Copiado!" : "Copiar JSON"}
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={handleDownloadJson}
                >
                  Baixar .json
                </button>
              </div>
            </div>
            <pre className="code-pre">{rawJson}</pre>
          </div>
        )}
      </div>
    </section>
  );
}
