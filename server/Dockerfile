FROM python:3.11-alpine
WORKDIR /app
RUN apk add --no-cache ca-certificates tzdata \
    && pip install --no-cache-dir edge-tts==7.2.8 langgraph==0.6.11 pypdf==5.7.0
COPY server/app.py /app/server/app.py
COPY server/agent_graph.py /app/server/agent_graph.py
COPY web /app/web
EXPOSE 5178
CMD ["python", "/app/server/app.py", "--host", "0.0.0.0", "--port", "5178"]
