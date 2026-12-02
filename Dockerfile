# Stage 1: Build React SPA (Node does not enter the final runtime image)
FROM node:22-alpine AS web-builder

WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci

COPY web/ ./
RUN npm run build


# Stage 2: Minimal Python 3.14 runtime serving both FastAPI and web/dist
FROM python:3.14-slim AS runtime

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PATH="/app/.venv/bin:$PATH"

RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    ca-certificates \
    cloc \
    && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/

WORKDIR /app

# Cache Python dependencies separately from application source
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project --extra api --extra llm

# Copy application code, versioned catalogs, and compiled React frontend
COPY README.md ./
COPY src/ ./src/
COPY catalogs/ ./catalogs/
COPY --from=web-builder /web/dist ./web/dist

RUN uv sync --frozen --no-dev --extra api --extra llm

RUN useradd --create-home --shell /usr/sbin/nologin appuser \
    && chown -R appuser:appuser /app

USER appuser

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3)"

CMD ["uvicorn", "extract_repo_skills.api:app", "--host", "0.0.0.0", "--port", "8000"]
