FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    TESTLAB_DB_PATH=/data/testlab.sqlite3

WORKDIR /app
COPY testlab_api.py requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt \
    && mkdir -p /data \
    && chown -R nobody:nogroup /app /data

USER nobody
EXPOSE 8765
CMD ["uvicorn", "testlab_api:app", "--host", "0.0.0.0", "--port", "8765"]
