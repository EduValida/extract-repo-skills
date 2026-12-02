import { useState } from "react";

const FEATURED_DEFAULT_SKILLS = [
  "python",
  "rust",
  "css",
  "typescript",
  "react",
  "flutter",
  "aspnet-core",
];

export default function AnalysisForm({
  form,
  onChange,
  onRun,
  loading,
  onCancel,
  localRepos,
  skills,
  apiStatus,
  onCheckBackend,
}) {
  const [showAdvanced, setShowAdvanced] = useState(false);

  const featuredSkills = skills.length
    ? skills.filter((s) => s.featured).slice(0, 7)
    : FEATURED_DEFAULT_SKILLS.map((slug) => ({ slug, title: slug }));

  const handleSubmit = (event) => {
    event.preventDefault();
    onRun();
  };

  return (
    <section className="panel" aria-label="Configuração da análise">
      <form onSubmit={handleSubmit}>
        <div className="form-grid">
          {/* Repositório */}
          <div className="field">
            <label className="field-label" htmlFor="input-repo">
              <span>Repositório</span>
              <span className="field-label-meta">local:alias ou HTTPS</span>
            </label>
            <input
              id="input-repo"
              className="text-input"
              type="text"
              list="local-repo-options"
              value={form.repository}
              onChange={(e) => onChange("repository", e.target.value)}
              placeholder="local:meu-repo ou https://github.com/org/repo.git"
              disabled={loading}
              required
            />
            <datalist id="local-repo-options">
              {localRepos.map((repo) => (
                <option key={repo.id} value={repo.id}>
                  {repo.name}
                </option>
              ))}
            </datalist>
            {localRepos.length > 0 && (
              <div className="quick-picks" aria-label="Repositórios locais">
                {localRepos.slice(0, 6).map((repo) => (
                  <button
                    key={repo.id}
                    type="button"
                    className={`chip-btn ${form.repository === repo.id ? "active" : ""}`}
                    onClick={() => onChange("repository", repo.id)}
                    disabled={loading}
                  >
                    {repo.id}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* E-mail(s) do contribuidor */}
          <div className="field">
            <label className="field-label" htmlFor="input-emails">
              <span>E-mail do Contribuidor</span>
              <span className="field-label-meta">vírgula para múltiplos</span>
            </label>
            <input
              id="input-emails"
              className="text-input"
              type="text"
              value={form.emailsText}
              onChange={(e) => onChange("emailsText", e.target.value)}
              placeholder="autor@exemplo.com"
              disabled={loading}
              required
            />
          </div>

          {/* Habilidade Alvo */}
          <div className="field">
            <label className="field-label" htmlFor="input-skill">
              <span>Habilidade Alvo</span>
              <span className="field-label-meta">
                {skills.length > 0 ? `${skills.length} catálogos` : "roadmap.sh"}
              </span>
            </label>
            <input
              id="input-skill"
              className="text-input"
              type="text"
              list="skill-catalog-options"
              value={form.skill}
              onChange={(e) => onChange("skill", e.target.value)}
              placeholder="python, rust, css..."
              disabled={loading}
              required
            />
            <datalist id="skill-catalog-options">
              {skills.map((item) => (
                <option key={item.slug} value={item.slug}>
                  {item.title}
                </option>
              ))}
            </datalist>
            <div className="quick-picks" aria-label="Habilidades rápidas">
              {featuredSkills.map((item) => (
                <button
                  key={item.slug}
                  type="button"
                  className={`chip-btn ${
                    form.skill.trim().toLowerCase() === item.slug ? "active" : ""
                  }`}
                  onClick={() => onChange("skill", item.slug)}
                  disabled={loading}
                >
                  {item.slug}
                </button>
              ))}
            </div>
          </div>
        </div>

        {showAdvanced && (
          <div className="advanced-box">
            <div className="field">
              <label className="field-label" htmlFor="select-mode">
                <span>Modo</span>
              </label>
              <select
                id="select-mode"
                className="select-input"
                value={form.mode}
                onChange={(e) => onChange("mode", e.target.value)}
                disabled={loading}
              >
                <option value="agent">agent</option>
                <option value="artifacts">artifacts</option>
              </select>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="input-ref">
                <span>Referência (ref)</span>
              </label>
              <input
                id="input-ref"
                className="text-input"
                type="text"
                value={form.ref}
                onChange={(e) => onChange("ref", e.target.value)}
                placeholder="HEAD"
                disabled={loading}
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="input-max-commits">
                <span>Máx. Commits (1–100)</span>
              </label>
              <input
                id="input-max-commits"
                className="text-input"
                type="number"
                min={1}
                max={100}
                value={form.maxCommits}
                onChange={(e) => onChange("maxCommits", e.target.value)}
                disabled={loading}
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="input-max-turns">
                <span>Máx. Turnos (1–32)</span>
              </label>
              <input
                id="input-max-turns"
                className="text-input"
                type="number"
                min={1}
                max={32}
                value={form.maxTurns}
                onChange={(e) => onChange("maxTurns", e.target.value)}
                disabled={loading || form.mode !== "agent"}
              />
            </div>
          </div>
        )}

        <div className="actions-bar">
          <div className="actions-group">
            <button type="submit" className="btn btn-primary" disabled={loading}>
              {loading ? "Executando..." : "Executar Análise"}
            </button>

            {loading && (
              <button type="button" className="btn btn-danger" onClick={onCancel}>
                Cancelar
              </button>
            )}
          </div>

          <div className="actions-group">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setShowAdvanced((v) => !v)}
              disabled={loading}
            >
              {showAdvanced ? "Ocultar opções" : "Opções"}
            </button>

            <button
              type="button"
              className="status-indicator"
              onClick={onCheckBackend}
              title="Verificar conexão com a API"
            >
              <span className={`status-square ${apiStatus}`} />
              <span>
                {apiStatus === "online"
                  ? "API Online"
                  : apiStatus === "checking"
                    ? "Verificando..."
                    : "API Offline"}
              </span>
            </button>
          </div>
        </div>
      </form>
    </section>
  );
}
