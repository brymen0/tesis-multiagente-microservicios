# syntax=docker/dockerfile:1

# --------------------------------------------------------------------------- #
# Etapa 1: builder — instala dependencias (torch CPU-only) y hornea el modelo.
# --------------------------------------------------------------------------- #
FROM python:3.11-slim AS builder

ENV PYTHONUNBUFFERED=1 \
    PYTHONHASHSEED=0 \
    PIP_NO_CACHE_DIR=1 \
    HF_HOME=/opt/hf \
    SENTENCE_TRANSFORMERS_HOME=/opt/hf/sentence-transformers

WORKDIR /app

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir --prefix=/install -r /app/requirements.txt

# Modelo horneado en build time con revisión fija (runtime offline y determinista).
ARG MODEL_ID=intfloat/multilingual-e5-small
ARG MODEL_REVISION=614241f622f53c4eeff9890bdc4f31cfecc418b3
ENV CLUSTERING_MODEL_ID=${MODEL_ID} \
    CLUSTERING_MODEL_REVISION=${MODEL_REVISION}
RUN PYTHONPATH=/install/lib/python3.11/site-packages \
    python -c "from sentence_transformers import SentenceTransformer; SentenceTransformer('${MODEL_ID}', revision='${MODEL_REVISION}')"

# --------------------------------------------------------------------------- #
# Etapa 2: runtime — solo el modelo horneado, dependencias y el script.
# --------------------------------------------------------------------------- #
FROM python:3.11-slim AS runtime

ENV PYTHONUNBUFFERED=1 \
    PYTHONHASHSEED=0 \
    HF_HOME=/opt/hf \
    SENTENCE_TRANSFORMERS_HOME=/opt/hf/sentence-transformers

ARG MODEL_ID=intfloat/multilingual-e5-small
ARG MODEL_REVISION=614241f622f53c4eeff9890bdc4f31cfecc418b3
ENV CLUSTERING_MODEL_ID=${MODEL_ID} \
    CLUSTERING_MODEL_REVISION=${MODEL_REVISION}

WORKDIR /app

COPY --from=builder /install /usr/local
COPY --from=builder /opt/hf /opt/hf
COPY cluster_use_cases.py /app/cluster_use_cases.py

ENTRYPOINT ["python", "/app/cluster_use_cases.py"]
