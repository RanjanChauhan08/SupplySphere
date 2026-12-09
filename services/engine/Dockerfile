# syntax=docker/dockerfile:1.7
FROM python:3.13-slim AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /app
COPY requirements.txt ./requirements.txt
RUN for i in 1 2 3; do for idx in https://pypi.org/simple https://mirrors.aliyun.com/pypi/simple https://pypi.tuna.tsinghua.edu.cn/simple; do pip install --default-timeout=20 --retries=3 -i $idx -r requirements.txt && break 2; done; sleep 5; done
COPY app ./app
# uid 1000 matches the API image's user, so both can write the shared media volume
RUN useradd --system --uid 1000 engine && mkdir -p /app/storage && chown engine:engine /app/storage
USER engine
ENV APP=mrp_app PORT=8101
EXPOSE 8101 8102 8103
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD python -c "import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\", \"8101\")}/health', timeout=2)" || exit 1
# exec keeps uvicorn as PID 1 so SIGTERM reaches it; requests in flight get 20 s to finish.
CMD ["sh", "-c", "exec uvicorn app.${APP}:app --host 0.0.0.0 --port ${PORT:-8101} --proxy-headers --timeout-graceful-shutdown 20"]
