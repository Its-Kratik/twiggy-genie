FROM python:3.12-slim

COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /bin/

WORKDIR /app/backend

COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

COPY backend/ ./
COPY data/ /app/seed_data/

ENV SEED_DATA_DIR=/app/seed_data \
    DEFAULT_DATABASE_URL=sqlite:////app/data/twiggy.db \
    PYTHONUNBUFFERED=1

RUN mkdir -p /app/data

EXPOSE 8000

CMD ["sh", "-c", "uv run python seed.py && uv run uvicorn main:app --host 0.0.0.0 --port 8000"]
