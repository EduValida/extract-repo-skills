import { useCallback, useEffect, useRef, useState } from "react";
import { fetchHealth, fetchMetadata, runAnalysis } from "./api.js";
import AgentFlowDiagram from "./components/AgentFlowDiagram.jsx";
import AnalysisForm from "./components/AnalysisForm.jsx";
import ResultsView from "./components/ResultsView.jsx";
import { FALLBACK_SKILLS, SAMPLE_RUNS } from "./sampleRuns.js";

export default function App() {
  const [apiStatus, setApiStatus] = useState("checking"); // checking | online | offline
  const [localRepos, setLocalRepos] = useState([]);
  const [skills, setSkills] = useState(FALLBACK_SKILLS);

  const [form, setForm] = useState({
    repository: "",
    emailsText: "",
    skill: "python",
    ref: "HEAD",
    maxCommits: 50,
    maxTurns: 16,
    mode: "agent",
  });

  const [loading, setLoading] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const [lastRequest, setLastRequest] = useState(null);
  const [isSample, setIsSample] = useState(false);

  const abortRef = useRef(null);
  const timerRef = useRef(null);

  const checkBackend = useCallback(async () => {
    setApiStatus("checking");
    try {
      await fetchHealth();
      setApiStatus("online");
      try {
        const meta = await fetchMetadata();
        if (Array.isArray(meta.local_repositories)) {
          setLocalRepos(meta.local_repositories);
          setForm((prev) =>
            prev.repository
              ? prev
              : {
                  ...prev,
                  repository: meta.local_repositories[0]?.id || "",
                }
          );
        }
        if (Array.isArray(meta.skills) && meta.skills.length > 0) {
          setSkills(meta.skills);
        }
        if (meta.defaults?.max_turns) {
          setForm((prev) => ({
            ...prev,
            maxTurns: meta.defaults.max_turns,
          }));
        }
      } catch {
        // /metadata fallback
      }
    } catch {
      setApiStatus("offline");
    }
  }, []);

  useEffect(() => {
    checkBackend();
  }, [checkBackend]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (abortRef.current) abortRef.current.abort();
    };
  }, []);

  const handleFieldChange = (field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const handleCancel = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setLoading(false);
    setError({
      code: "cancelled",
      message: "Análise cancelada pelo usuário.",
    });
  };

  const handleRun = async () => {
    const repository = form.repository.trim();
    const skill = form.skill.trim().toLowerCase();
    const emails = form.emailsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    if (!repository) {
      setError({
        code: "invalid_request",
        message: "Informe um repositório Git (local:alias ou URL HTTPS).",
      });
      return;
    }
    if (emails.length === 0) {
      setError({
        code: "invalid_request",
        message: "Informe ao menos um e-mail de autor.",
      });
      return;
    }
    if (!skill) {
      setError({
        code: "invalid_request",
        message: "Informe a habilidade alvo (ex.: python, rust, css).",
      });
      return;
    }

    const maxCommits = Number.parseInt(form.maxCommits, 10);
    const maxTurns = Number.parseInt(form.maxTurns, 10);

    const payload = {
      repository,
      user: { emails },
      skill,
      ref: form.ref.trim() || "HEAD",
      max_commits: Number.isFinite(maxCommits) ? Math.min(100, Math.max(1, maxCommits)) : 50,
      dry_run: false,
      mode: form.mode,
    };

    if (form.mode === "agent" && Number.isFinite(maxTurns)) {
      payload.max_turns = Math.min(32, Math.max(1, maxTurns));
    }

    setError(null);
    setResult(null);
    setIsSample(false);
    setLastRequest(payload);
    setLoading(true);
    setElapsedMs(0);

    const startedAt = performance.now();
    timerRef.current = setInterval(() => {
      setElapsedMs(performance.now() - startedAt);
    }, 100);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const data = await runAnalysis(payload, { signal: controller.signal });
      setElapsedMs(performance.now() - startedAt);
      setResult(data);
      setApiStatus("online");
    } catch (err) {
      if (err.name === "AbortError") return;
      setError({
        code: err.code || "request_failed",
        status: err.status,
        message:
          err.message ||
          "Não foi possível concluir a análise. Verifique se a API está em execução.",
        details: err.details,
      });
    } finally {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      abortRef.current = null;
      setLoading(false);
    }
  };

  const handleLoadSample = (sample) => {
    if (loading) return;
    setError(null);
    setForm({
      repository: sample.request.repository,
      emailsText: sample.request.user.emails.join(", "),
      skill: sample.request.skill,
      ref: sample.request.ref,
      maxCommits: sample.request.max_commits,
      maxTurns: sample.request.max_turns,
      mode: sample.request.mode,
    });
    setLastRequest(sample.request);
    setElapsedMs(sample.elapsedMs);
    setResult(sample.response);
    setIsSample(true);
  };

  return (
    <div className="app-shell">
      <main className="page-frame">
        {apiStatus === "offline" && (
          <div className="notice-strip warning">
            <span>
              API indisponível em <code>127.0.0.1:8000</code> ·{" "}
              <code>uv run uvicorn extract_repo_skills.api:app --env-file .env --port 8000</code>
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={checkBackend}
            >
              Reconectar
            </button>
          </div>
        )}

        <AgentFlowDiagram loading={loading} />

        <AnalysisForm
          form={form}
          onChange={handleFieldChange}
          onRun={handleRun}
          loading={loading}
          onCancel={handleCancel}
          localRepos={localRepos}
          skills={skills}
          apiStatus={apiStatus}
          onCheckBackend={checkBackend}
        />

        <section className="presets-bar" aria-label="Exemplos">
          <span className="presets-label">Exemplos</span>
          <div className="presets-list">
            {SAMPLE_RUNS.map((sample) => (
              <button
                key={sample.id}
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => handleLoadSample(sample)}
                disabled={loading}
                title={sample.description}
              >
                {sample.label}
              </button>
            ))}
          </div>
        </section>

        {error && (
          <div className="notice-strip error" role="alert">
            <div>
              <strong>
                ERRO{error.status ? ` HTTP ${error.status}` : ""} [{error.code}]:
              </strong>{" "}
              {error.message}
              {Array.isArray(error.details) && error.details.length > 0 && (
                <div style={{ marginTop: 4, fontFamily: "var(--font-mono)", fontSize: 12 }}>
                  {error.details
                    .map((d) => `${(d.location || []).join(".")}: ${d.message}`)
                    .join(" · ")}
                </div>
              )}
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setError(null)}
            >
              Fechar
            </button>
          </div>
        )}

        {loading && (
          <section className="progress-panel" aria-live="polite">
            <h2 className="progress-title">
              <span className="pulse-square" />
              Agente analisando {lastRequest?.repository} ({lastRequest?.skill})...
            </h2>
            <span className="timer-box">{(elapsedMs / 1000).toFixed(1)}s</span>
          </section>
        )}

        {!loading && result && (
          <ResultsView
            key={`${lastRequest?.repository}-${lastRequest?.skill}-${result.status}-${isSample}`}
            result={result}
            requestMeta={lastRequest}
            elapsedMs={elapsedMs}
            isSample={isSample}
          />
        )}
      </main>
    </div>
  );
}
