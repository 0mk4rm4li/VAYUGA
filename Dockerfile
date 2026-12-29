FROM python:3.12-slim

WORKDIR /app

ARG WITH_SITL=0
COPY requirements.txt requirements-sitl.txt ./
RUN pip install --no-cache-dir -r requirements.txt && \
    if [ "$WITH_SITL" = "1" ]; then pip install --no-cache-dir -r requirements-sitl.txt; fi

COPY . .

ENV PYTHONUNBUFFERED=1
EXPOSE 5000 5760 14550/udp 8554 2121 60000-60020

CMD ["python", "app.py"]
